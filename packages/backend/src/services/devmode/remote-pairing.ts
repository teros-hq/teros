/**
 * Developer Mode: Teros Remote already paired (DEVM-REQ-22).
 *
 * The Teros Remote service of Developer Mode (docker/devmode/remote-user.sh) pairs
 * its daemon with this install and hands the key over in a file only it and the
 * backend mount (`DEVMODE_REMOTE_KEY_FILE`). Here the backend does the half a
 * person does by hand elsewhere: it installs the Teros Remote app in the Private
 * workspace of the admin the installer created (`TEROS_DEVMODE_ADMIN`), stores
 * the key as that app's `TEROS_REMOTE_KEY` the way the app's credential form
 * does, and gives that admin's agents access. The install is remembered in
 * `devmode_remote_pairings`, so a start with Developer Mode off removes it and its
 * pairing. The key is never logged.
 *
 * The same install carries, as its app instructions (`App.context`, which reaches
 * every agent with access to the app as `<app_instructions>`), what those agents
 * must know to work on Teros itself (DEVM-REQ-25). It lives and goes with the
 * install, so outside Developer Mode no agent receives it.
 */
import { readFileSync } from "node:fs"
import { REMOTE_DEVICE_KEY_SECRET, REMOTE_MCA_ID } from "@teros/shared"
import type { Db } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import { createLogger } from "../../lib/logger"
import { readDevmodeState } from "./state"

const log = createLogger("DevmodeRemote")

/** Name of the app in the admin's workspace; the default name if it is taken. */
export const DEVMODE_REMOTE_APP_NAME = "teros-source"

/**
 * What the admin's agents are told, in every conversation, through the Teros
 * Remote install of Developer Mode.
 * @spec DEVM-REQ-25
 */
export const DEVMODE_REMOTE_CONTEXT = [
  "Developer Mode: the root folder this app reaches is the source code of this Teros install, the code Teros itself runs. Changing it changes Teros.",
  "- Before changing anything, read CODEBASE.md at that root: it says where each part lives (for example the interface colors, the chat composer, /health, Setup rows, apps). Go to the file it names instead of searching the whole tree.",
  "- Commit your change with git, then reload Teros with the Teros Admin app (its reload). Changes to the web app show without a reload; the backend, shared packages and apps need the reload. Install dependencies only through this app, never with other tools.",
  "- If a reload does not start, Teros goes back by itself to the last version that started, keeps your change in a branch teros-failed/<time>, and this conversation is told.",
  "- A reload does not restart the container agent (packages/backend/src/container-agent.ts and what it imports); a change there needs a person to restart it.",
  "- This app's commands run in a Linux container of Developer Mode, not on the person's computer: the programs and files of that computer are not here, so never conclude from here that something is missing there. A service running on that computer is reached at host.docker.internal, not localhost.",
].join("\n")

/** @spec DEVM-REQ-22 */
export interface DevmodeRemotePairing {
  appId: string
  workspaceId: string
  userId: string
  createdAt: string
}

/** @spec DEVM-REQ-22 */
export interface DevmodeRemoteDeps {
  pairings: {
    list(): Promise<DevmodeRemotePairing[]>
    insert(pairing: DevmodeRemotePairing): Promise<void>
    remove(appId: string): Promise<void>
  }
  findUserByEmail(
    email: string,
  ): Promise<{ userId: string; role?: string; privateWorkspaceId?: string } | null>
  apps: {
    getApp(appId: string): Promise<{ appId: string; status?: string; context?: string } | null>
    createWorkspaceApp(
      workspaceId: string,
      mcaId: string,
      name: string,
      userId: string,
    ): Promise<{ appId: string }>
    deleteApp(appId: string, userId: string): Promise<{ success: boolean; error?: string }>
    grantAccessToUserSuperagents(userId: string, appId: string): Promise<void>
    updateAppContext(
      appId: string,
      userId: string,
      context: string,
    ): Promise<{ success: boolean; error?: string }>
  }
  credentials: {
    get(userId: string, appId: string): Promise<Record<string, unknown> | undefined | null>
    merge(
      userId: string,
      appId: string,
      mcaId: string,
      patch: Record<string, string>,
    ): Promise<void>
    revoke(userId: string, appId: string): Promise<void>
  }
  readKey(): string | null
  env?: NodeJS.ProcessEnv
}

/** @spec DEVM-REQ-22 */
export type DevmodeRemoteOutcome =
  | "off"
  | "removed"
  | "waiting-for-key"
  | "no-admin"
  | "paired"
  | "already-paired"

const ADMIN_ROLES = new Set(["admin", "super"])

async function removePairing(
  deps: DevmodeRemoteDeps,
  pairing: DevmodeRemotePairing,
): Promise<void> {
  await deps.credentials.revoke(pairing.userId, pairing.appId)
  if (await deps.apps.getApp(pairing.appId)) {
    const result = await deps.apps.deleteApp(pairing.appId, pairing.userId)
    if (!result.success) throw new Error(`could not remove app ${pairing.appId}: ${result.error}`)
  }
  await deps.pairings.remove(pairing.appId)
}

async function createApp(deps: DevmodeRemoteDeps, workspaceId: string, userId: string) {
  try {
    return await deps.apps.createWorkspaceApp(
      workspaceId,
      REMOTE_MCA_ID,
      DEVMODE_REMOTE_APP_NAME,
      userId,
    )
  } catch (err) {
    if (!/already in use/.test(String((err as Error)?.message))) throw err
    return deps.apps.createWorkspaceApp(workspaceId, REMOTE_MCA_ID, "", userId)
  }
}

/**
 * Sets the install's app instructions to DEVMODE_REMOTE_CONTEXT when they differ;
 * true when it changed them.
 * @spec DEVM-REQ-25
 */
async function ensureInstructions(
  deps: DevmodeRemoteDeps,
  pairing: DevmodeRemotePairing,
): Promise<boolean> {
  if ((await deps.apps.getApp(pairing.appId))?.context === DEVMODE_REMOTE_CONTEXT) return false
  const result = await deps.apps.updateAppContext(
    pairing.appId,
    pairing.userId,
    DEVMODE_REMOTE_CONTEXT,
  )
  if (!result.success) throw new Error(`could not set the app instructions: ${result.error}`)
  return true
}

/**
 * Brings the Teros Remote app of Developer Mode in line with the install, once.
 * Idempotent: safe at every start and on every retry.
 * @spec DEVM-REQ-22
 */
export async function syncDevmodeRemote(deps: DevmodeRemoteDeps): Promise<DevmodeRemoteOutcome> {
  const env = deps.env ?? process.env
  const pairings = await deps.pairings.list()

  if (!readDevmodeState(env).enabled) {
    for (const pairing of pairings) await removePairing(deps, pairing)
    return pairings.length > 0 ? "removed" : "off"
  }

  const key = deps.readKey()
  if (!key) return "waiting-for-key"

  const email = env.TEROS_DEVMODE_ADMIN?.trim()
  const admin = email ? await deps.findUserByEmail(email) : null
  if (!admin || !ADMIN_ROLES.has(admin.role ?? "") || !admin.privateWorkspaceId) return "no-admin"
  const workspaceId = admin.privateWorkspaceId

  let current: DevmodeRemotePairing | null = null
  for (const pairing of pairings) {
    const app = await deps.apps.getApp(pairing.appId)
    if (!current && app && pairing.userId === admin.userId && pairing.workspaceId === workspaceId) {
      current = pairing
    } else {
      await removePairing(deps, pairing)
    }
  }

  let outcome: DevmodeRemoteOutcome = "already-paired"
  if (!current) {
    const app = await createApp(deps, workspaceId, admin.userId)
    current = {
      appId: app.appId,
      workspaceId,
      userId: admin.userId,
      createdAt: new Date().toISOString(),
    }
    await deps.pairings.insert(current)
    outcome = "paired"
  }

  const stored = (await deps.credentials.get(admin.userId, current.appId))?.[
    REMOTE_DEVICE_KEY_SECRET
  ]
  if (stored !== key) {
    await deps.credentials.merge(admin.userId, current.appId, REMOTE_MCA_ID, {
      [REMOTE_DEVICE_KEY_SECRET]: key,
    })
    outcome = "paired"
  }
  if (await ensureInstructions(deps, current)) outcome = "paired"
  await deps.apps.grantAccessToUserSuperagents(admin.userId, current.appId)
  return outcome
}

/** Reads the key the Teros Remote service handed over; null until it exists. */
export function readDevmodeRemoteKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = env.DEVMODE_REMOTE_KEY_FILE
  if (!file) return null
  try {
    const key = readFileSync(file, "utf8").trim()
    return key.length > 0 ? key : null
  } catch {
    return null
  }
}

/** The pairings collection on MongoDB. */
export function mongoDevmodeRemotePairings(db: Db): DevmodeRemoteDeps["pairings"] {
  const pairings = collection<DevmodeRemotePairing>(db, COLLECTIONS.devmodeRemotePairings)
  return {
    list: () => pairings.find({}, { projection: { _id: 0 } }).toArray(),
    insert: async (pairing) => {
      await pairings.insertOne({ ...pairing })
    },
    remove: async (appId) => {
      await pairings.deleteOne({ appId })
    },
  }
}

/**
 * Runs the sync at start and again every `intervalMs` while the Teros Remote
 * service has not handed the key over yet, or the admin has no Private workspace
 * yet (it is created at their first sign-in, after the installer created them).
 * Errors are logged (never the key) and retried at the next tick.
 * @spec DEVM-REQ-22
 */
export function startDevmodeRemotePairing(
  deps: DevmodeRemoteDeps,
  intervalMs = 15_000,
): { stop(): void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let warnedNoAdmin = false
  const tick = async () => {
    let again = false
    try {
      const outcome = await syncDevmodeRemote(deps)
      if (outcome === "waiting-for-key") again = true
      else if (outcome === "no-admin") {
        again = true
        if (!warnedNoAdmin) {
          warnedNoAdmin = true
          log.warn(
            "Developer Mode: TEROS_DEVMODE_ADMIN does not name an admin with a Private workspace yet; Teros Remote is installed once it does (after the admin's first sign-in)",
          )
        }
      } else if (outcome === "paired" || outcome === "removed") {
        log.info({ outcome }, "Developer Mode: Teros Remote app updated")
      }
    } catch (err) {
      log.error(
        { err: (err as Error)?.message },
        "Developer Mode: Teros Remote pairing failed; retrying",
      )
      again = true
    }
    if (again && !stopped) timer = setTimeout(tick, intervalMs)
  }
  void tick()
  return {
    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
    },
  }
}
