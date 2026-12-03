/**
 * Starts the update outside the backend: a one-shot container on the host's Docker, from the
 * updater image of this release, with the install folder mounted at the same absolute path
 * (docker/updater/run.sh). Also reads the status file that container writes.
 *
 * Every argument of every docker command is fixed here or comes from the install's own
 * configuration; the only value from outside is the target version, checked to be x.y.z.
 *
 * @spec UPD-REQ-16 UPD-REQ-17 UPD-REQ-18 UPD-REQ-19 UPD-NFR-2
 */

import { execFile } from "node:child_process"
import { readFileSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { isTargetVersion } from "./versions"

export const UPDATER_IMAGE_REPO = "ghcr.io/teros-hq/teros-updater"

/** Steps of an update, in order, as the status file names them. */
export type UpdateStep = "preparing" | "downloading" | "restarting" | "done" | "failed"

/** The status file `<install>/data/update/status.json`. */
export interface UpdateStatusFile {
  step: UpdateStep
  version: string
  from: string
  at: string
  message: string
  log: string
}

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
}

export type Exec = (cmd: string, args: string[], timeoutMs: number) => Promise<ExecResult>

export interface UpdateRunnerDeps {
  /** Absolute path of the install folder on the host (`TEROS_INSTALL_DIR`); null outside an install. */
  installDir: string | null
  /** Name of the install (`TEROS_INSTALL`), which prefixes its containers. */
  installName: string
  /** The running version: the updater image of this release is used. */
  runningVersion: string | null
  exec?: Exec
  readFile?: (path: string) => string | null
  /** Owner of a path as this process sees it; null when it cannot be read. */
  owner?: (path: string) => { uid: number; gid: number } | null
}

const STEPS = new Set<UpdateStep>(["preparing", "downloading", "restarting", "done", "failed"])
const NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/
const IMAGE_TAG = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,40})?$/

const defaultExec: Exec = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const errCode = (err as { code?: unknown } | null)?.code
      const code = err ? (typeof errCode === "number" ? errCode : 1) : 0
      resolve({
        code,
        stdout: String(stdout),
        stderr: String(stderr || (err && !stdout ? err.message : "")),
      })
    })
  })

function defaultReadFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

function defaultOwner(path: string): { uid: number; gid: number } | null {
  try {
    const st = statSync(path)
    return { uid: st.uid, gid: st.gid }
  } catch {
    return null
  }
}

/** Why the runner cannot start an update on this install. */
export class UpdateUnavailableError extends Error {}

export class UpdateRunner {
  private readonly exec: Exec
  private readonly readFile: (path: string) => string | null
  private readonly owner: (path: string) => { uid: number; gid: number } | null

  constructor(private readonly deps: UpdateRunnerDeps) {
    this.exec = deps.exec ?? defaultExec
    this.readFile = deps.readFile ?? defaultReadFile
    this.owner = deps.owner ?? defaultOwner
  }

  /** The install can be updated from inside Teros: its folder and the updater image are known. */
  available(): boolean {
    const { installDir, installName, runningVersion } = this.deps
    return Boolean(
      installDir?.startsWith("/") &&
        NAME.test(installName) &&
        runningVersion &&
        IMAGE_TAG.test(runningVersion),
    )
  }

  get containerName(): string {
    return `${this.deps.installName}-updater`
  }

  get image(): string {
    return `${UPDATER_IMAGE_REPO}:${this.deps.runningVersion}`
  }

  get statusPath(): string | null {
    return this.deps.installDir ? join(this.deps.installDir, "data", "update", "status.json") : null
  }

  private hostEnv(): string[] {
    // The installer works on $HOME/.teros: HOME is the folder that holds the install.
    return ["-e", `HOME=${dirname(this.deps.installDir as string)}`]
  }

  /**
   * Run as the owner of the install folder, so the files the installer writes stay that
   * person's: on Linux a root updater would leave ~/.teros owned by root. The owner is read
   * from `mcas/`, mounted at the same path. Docker Desktop shows mounts as root and maps root's
   * writes to the host user, so an owner of 0 runs as root. A non-root updater joins the group
   * of the Docker socket to reach Docker.
   */
  private userArgs(): string[] {
    const dir = this.deps.installDir as string
    const own = this.owner(join(dir, "mcas"))
    if (!own || own.uid === 0) return []
    const args = ["--user", `${own.uid}:${own.gid}`]
    const sock = this.owner("/var/run/docker.sock")
    if (sock) args.push("--group-add", String(sock.gid))
    return args
  }

  private mounts(): string[] {
    const dir = this.deps.installDir as string
    return ["-v", "/var/run/docker.sock:/var/run/docker.sock", "-v", `${dir}:${dir}`]
  }

  /** The status file, or null when there is none or it cannot be read. @spec UPD-REQ-19 */
  readStatus(): UpdateStatusFile | null {
    const path = this.statusPath
    const text = path ? this.readFile(path) : null
    if (!text) return null
    try {
      const d = JSON.parse(text)
      if (!d || !STEPS.has(d.step)) return null
      return {
        step: d.step,
        version: typeof d.version === "string" ? d.version : "",
        from: typeof d.from === "string" ? d.from : "",
        at: typeof d.at === "string" ? d.at : "",
        message: typeof d.message === "string" ? d.message : "",
        log: typeof d.log === "string" ? d.log : "",
      }
    } catch {
      return null
    }
  }

  /** An updater container of this install is running. @spec UPD-REQ-18 */
  async running(): Promise<boolean> {
    if (!this.available()) return false
    const res = await this.exec(
      "docker",
      ["ps", "-q", "--filter", `name=^${this.containerName}$`, "--filter", "status=running"],
      15_000,
    )
    return res.code === 0 && res.stdout.trim() !== ""
  }

  /**
   * Developer Mode with local work the update would overwrite: the message says what is in the
   * way. Without Developer Mode, or when the check cannot run, nothing blocks.
   * @spec UPD-REQ-16
   */
  async localWork(): Promise<{ blocked: boolean; message: string }> {
    if (!this.available()) return { blocked: false, message: "" }
    const res = await this.exec(
      "docker",
      [
        "run",
        "--rm",
        ...this.userArgs(),
        ...this.mounts(),
        ...this.hostEnv(),
        this.image,
        "check-local-work",
      ],
      5 * 60_000,
    )
    return res.code === 3
      ? { blocked: true, message: res.stdout.trim().slice(0, 4000) }
      : { blocked: false, message: "" }
  }

  /**
   * Starts the updater container for `target` and returns once Docker has started it. The
   * container is removed when it ends; it is not part of the Compose project. It shares the
   * host's network: the installer checks that the backend is ready on `localhost`, which on a
   * network of its own would be the container itself and never answer.
   * @spec UPD-REQ-17 UPD-REQ-39 UPD-NFR-2
   */
  async start(target: string, installUrl?: string): Promise<void> {
    if (!this.available())
      throw new UpdateUnavailableError("This install cannot be updated from inside Teros.")
    if (!isTargetVersion(target))
      throw new UpdateUnavailableError(`Not a release version: ${String(target)}`)
    // A finished updater of an earlier run may still be listed for a moment; --rm removes it.
    await this.exec("docker", ["rm", "-f", this.containerName], 15_000)
    const env = [...this.hostEnv(), "-e", `TEROS_VERSION=${target}`]
    if (installUrl) env.push("-e", `TEROS_INSTALL_URL=${installUrl}`)
    const res = await this.exec(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        this.containerName,
        "--label",
        "ai.teros.role=updater",
        "--network",
        "host",
        ...this.userArgs(),
        ...this.mounts(),
        ...env,
        this.image,
      ],
      5 * 60_000,
    )
    if (res.code !== 0) {
      throw new UpdateUnavailableError(
        `Could not start the update: ${(res.stderr || res.stdout).trim().slice(0, 300)}`,
      )
    }
  }
}
