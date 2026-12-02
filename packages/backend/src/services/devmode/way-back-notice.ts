/**
 * The notice a conversation gets when the reload it asked for did not start and
 * Developer Mode went back to the last version that started (DEVM-REQ-9).
 */
import {
  markRollbackAnnounced,
  readAnnouncedRollback,
  readDevmodeState,
  readReloadRequest,
} from "./state"

/** Parses the keeper's compact UTC time (20261130T143613Z) into epoch ms. */
function parseCompactUtc(at: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(at)
  if (!m) return null
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number)
  return Date.UTC(y, mo - 1, d, h, mi, s)
}

/** The way back this conversation must still be told about, without marking it told. */
function untoldWayBack(channelId: string, env: NodeJS.ProcessEnv) {
  const { enabled, lastRollback } = readDevmodeState(env)
  if (!enabled || !lastRollback?.failedBranch || !lastRollback.restoredTo) return null
  const request = readReloadRequest(env)
  if (request?.channelId !== channelId) return null
  const rolledBackAt = parseCompactUtc(lastRollback.at)
  const requestedAt = Date.parse(request.at)
  if (rolledBackAt === null || Number.isNaN(requestedAt)) return null
  // The keeper's time has whole seconds: compare at that precision.
  if (rolledBackAt < Math.floor(requestedAt / 1000) * 1000) return null
  if (readAnnouncedRollback(env) === lastRollback.at) return null
  return lastRollback
}

/**
 * Whether this conversation is owed a way-back notice. A way back can take longer
 * than the resume service's zombie threshold (up to 10 minutes when dependencies
 * changed, DEVM-NFR-4); that conversation is still resumed, to be told.
 * @spec DEVM-REQ-9
 */
export function owesWayBackNotice(
  channelId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return untoldWayBack(channelId, env) !== null
}

/**
 * Returns the way-back notice for this conversation, once: only when it asked for
 * the last reload, a way back happened after that request, and that way back was
 * not told yet. Marks it as told. Null otherwise.
 * @spec DEVM-REQ-9
 */
export function takeWayBackNotice(
  channelId: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const lastRollback = untoldWayBack(channelId, env)
  if (!lastRollback?.failedBranch || !lastRollback.restoredTo) return null
  markRollbackAnnounced(lastRollback.at, env)

  const lines = [
    `Developer Mode: the code you reloaded did not start, so Teros went back by itself to the last version that started (commit ${lastRollback.restoredTo.slice(0, 12)}).`,
    `Your change is kept, uncommitted edits included, in the git branch ${lastRollback.failedBranch}.`,
  ]
  if (lastRollback.logTail?.length) {
    lines.push("Last lines of the failed start:", "```", ...lastRollback.logTail, "```")
  }
  return lines.join("\n")
}
