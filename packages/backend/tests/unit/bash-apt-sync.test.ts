import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const IMAGE = join(import.meta.dir, "..", "..", "..", "..", "mcas", "mca.teros.bash", "docker")
const BASH = spawnSync("bash", ["-c", "command -v bash"], { encoding: "utf8" }).stdout.trim() || "bash"
const BASH_MAJOR = Number(spawnSync(BASH, ["-c", "echo ${BASH_VERSINFO[0]}"], { encoding: "utf8" }).stdout.trim())
const HAS_HANDLER = BASH_MAJOR >= 4

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "apt-sync-"))
  const stubs = join(root, "stubs")
  const bin = join(root, "bin")
  mkdirSync(stubs)
  mkdirSync(bin)
  writeFileSync(join(root, "apt-packages.txt"), "mytool-pkg\n")
  writeFileSync(join(stubs, "dpkg-query"), `#!/bin/sh\n[ -x "${bin}/mytool" ] && printf 'install ok installed'\nexit 0\n`)
  writeFileSync(
    join(stubs, "apt-get"),
    `#!/bin/sh\necho "$@" >> "${root}/apt.log"\nprintf '#!/bin/sh\\necho ran mytool "$@"\\n' > "${bin}/mytool"\nchmod +x "${bin}/mytool"\n`,
  )
  chmodSync(join(stubs, "dpkg-query"), 0o755)
  chmodSync(join(stubs, "apt-get"), 0o755)
  copyFileSync(join(IMAGE, "apt-sync.sh"), join(stubs, "teros-apt-sync"))
  chmodSync(join(stubs, "teros-apt-sync"), 0o755)
  const env = {
    ...process.env,
    PATH: `${stubs}:${bin}:/usr/bin:/bin`,
    BASH_ENV: join(IMAGE, "bash-env.sh"),
    TEROS_APT_LIST: join(root, "apt-packages.txt"),
    TEROS_APT_GET: join(stubs, "apt-get"),
    TEROS_APT_STAMP: join(root, "stamp"),
  }
  const run = (command: string) => spawnSync(BASH, ["-c", command], { env, encoding: "utf8" })
  const aptCalls = () => (existsSync(join(root, "apt.log")) ? readFileSync(join(root, "apt.log"), "utf8").trim().split("\n") : [])
  return { run, aptCalls }
}

describe("a system package installed in one container is usable in the other (TOM-REQ-30)", () => {
  it.skipIf(!HAS_HANDLER)("[TOM-AC-30] a command that is not found is installed from the shared apt list, then runs", () => {
    const { run, aptCalls } = sandbox()
    const out = run("mytool hi")
    expect(out.stdout).toBe("ran mytool hi\n")
    expect(out.status).toBe(0)
    expect(aptCalls().join("\n")).toContain("install")
    expect(aptCalls().join("\n")).toContain("mytool-pkg")
  })

  it.skipIf(!HAS_HANDLER)("[TOM-AC-30] a command no recorded package provides is still not found, and the list is not retried on every miss", () => {
    const { run, aptCalls } = sandbox()
    run("mytool hi")
    const before = aptCalls().length
    const out = run("nosuchprogram")
    expect(out.status).toBe(127)
    expect(out.stderr).toContain("nosuchprogram: command not found")
    run("nosuchprogram")
    expect(aptCalls().length).toBe(before)
  })

  it("[TOM-AC-30] both containers load it: non-interactive bash through BASH_ENV, terminal shells through bash.bashrc", () => {
    const dockerfile = readFileSync(join(IMAGE, "Dockerfile"), "utf8")
    expect(dockerfile).toContain("ENV BASH_ENV=/etc/teros/bash-env.sh")
    expect(dockerfile).toContain("/etc/bash.bashrc")
    expect(dockerfile).toContain("/usr/local/bin/teros-apt-sync")
  })

  it("[TOM-AC-30] a bash whose stdin is a socket (Node's spawn) reads bash.bashrc instead of BASH_ENV, so the hook comes before its non-interactive return", () => {
    const dockerfile = readFileSync(join(IMAGE, "Dockerfile"), "utf8")
    expect(dockerfile).toContain("sed -i '1i . /etc/teros/bash-env.sh' /etc/bash.bashrc")
    expect(dockerfile).not.toContain(">> /etc/bash.bashrc")
  })
})
