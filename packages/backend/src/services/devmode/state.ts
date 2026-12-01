/**
 * Developer Mode state, as the backend reads it.
 *
 * Developer Mode runs the backend from a source copy (DEVM). Two pieces outside the
 * backend keep its state in a shared folder, because a backend that does not start
 * cannot record anything:
 *   - the start wrapper marks healthy starts and asks for the way back;
 *   - the git keeper records the last version that started and does the way back.
 *
 * Contract of the folder (`DEVMODE_STATE_DIR`, set only in Developer Mode):
 *   - `last-good`           the 40-char commit of the last start that answered /health
 *   - `last-rollback.json`  the last way back: { at, failedBranch, restoredTo, logTail? }
 *                           or, when the failed change could not be saved, { at, error }
 *   - `reload-request.json` the conversation that asked for the last reload:
 *                           { channelId, at } (ISO time), written by the backend
 *   - `rollback-announced`  the `at` of the last way back already told to a conversation
 *
 * `TEROS_DEVMODE=1` says Developer Mode is on.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** @spec DEVM-REQ-7 DEVM-REQ-8 DEVM-REQ-9 */
export interface DevmodeRollback {
  /** UTC time of the way back, as written by the keeper (e.g. 20261130T143613Z). */
  at: string
  /** Branch that keeps the failed change; absent when it could not be saved. */
  failedBranch?: string
  /** Commit the source copy was put back at; absent when nothing was reset. */
  restoredTo?: string
  /** Last lines of the failed start's log. */
  logTail?: string[]
  /** Why nothing was reset (the failed change could not be saved). */
  error?: string
}

/** @spec DEVM-REQ-6 CADM-REQ-4 */
export interface DevmodeState {
  enabled: boolean
  /** Last version that started; null when Developer Mode is off or nothing started yet. */
  lastGood: string | null
  lastRollback: DevmodeRollback | null
}

const SHA = /^[0-9a-f]{40}$/

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim()
  } catch {
    return null
  }
}

function parseRollback(raw: string | null): DevmodeRollback | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<DevmodeRollback>
    if (typeof value?.at !== "string") return null
    return {
      at: value.at,
      ...(typeof value.failedBranch === "string" ? { failedBranch: value.failedBranch } : {}),
      ...(typeof value.restoredTo === "string" ? { restoredTo: value.restoredTo } : {}),
      ...(Array.isArray(value.logTail)
        ? { logTail: value.logTail.filter((l) => typeof l === "string") }
        : {}),
      ...(typeof value.error === "string" ? { error: value.error } : {}),
    }
  } catch {
    return null
  }
}

/**
 * Reads the Developer Mode state from the environment and the state folder.
 * @spec DEVM-REQ-6 DEVM-REQ-9 CADM-REQ-4
 */
export function readDevmodeState(env: NodeJS.ProcessEnv = process.env): DevmodeState {
  const enabled = env.TEROS_DEVMODE === "1"
  const dir = env.DEVMODE_STATE_DIR
  if (!enabled || !dir) return { enabled, lastGood: null, lastRollback: null }
  const sha = readText(join(dir, "last-good"))
  return {
    enabled,
    lastGood: sha && SHA.test(sha) ? sha : null,
    lastRollback: parseRollback(readText(join(dir, "last-rollback.json"))),
  }
}

/** @spec DEVM-REQ-9 CADM-REQ-2 */
export interface DevmodeReloadRequest {
  channelId: string
  /** ISO time of the request. */
  at: string
}

function stateDir(env: NodeJS.ProcessEnv): string | null {
  return env.TEROS_DEVMODE === "1" && env.DEVMODE_STATE_DIR ? env.DEVMODE_STATE_DIR : null
}

function writeAtomic(path: string, body: string): void {
  writeFileSync(`${path}.tmp`, body)
  renameSync(`${path}.tmp`, path)
}

/**
 * Records which conversation asked for a reload, so a way back after it can be told
 * to that conversation. Does nothing when Developer Mode is off.
 * @spec DEVM-REQ-9 CADM-REQ-2
 */
export function recordReloadRequest(
  channelId: string,
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): void {
  const dir = stateDir(env)
  if (!dir) return
  const request: DevmodeReloadRequest = { channelId, at: now.toISOString() }
  writeAtomic(join(dir, "reload-request.json"), `${JSON.stringify(request)}\n`)
}

/** @spec DEVM-REQ-9 */
export function readReloadRequest(
  env: NodeJS.ProcessEnv = process.env,
): DevmodeReloadRequest | null {
  const dir = stateDir(env)
  if (!dir) return null
  try {
    const value = JSON.parse(
      readText(join(dir, "reload-request.json")) ?? "",
    ) as Partial<DevmodeReloadRequest>
    return typeof value?.channelId === "string" && typeof value.at === "string"
      ? { channelId: value.channelId, at: value.at }
      : null
  } catch {
    return null
  }
}

/** @spec DEVM-REQ-9 */
export function readAnnouncedRollback(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = stateDir(env)
  return dir ? readText(join(dir, "rollback-announced")) : null
}

/** @spec DEVM-REQ-9 */
export function markRollbackAnnounced(at: string, env: NodeJS.ProcessEnv = process.env): void {
  const dir = stateDir(env)
  if (dir) writeAtomic(join(dir, "rollback-announced"), `${at}\n`)
}
