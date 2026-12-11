import { log } from "../logger"

/**
 * A compaction summary failed or timed out, and the turn kept a truncated
 * window instead. The user is not told. The backend points the reporter at
 * its error report so a registered Sentry adapter hears it (TPROV-REQ-15).
 */
export interface CompactionTruncationNotice {
  channelId: string
  sessionId: string
  reason: "timeout" | "error"
  messagesBefore: number
  messagesAfter: number
  detail?: string
}

let reporter: ((notice: CompactionTruncationNotice) => void) | null = null

/**
 * @spec TPROV-REQ-15
 */
export function setCompactionTruncationReporter(
  next: ((notice: CompactionTruncationNotice) => void) | null,
): void {
  reporter = next
}

/**
 * Loud report of a kept truncation. Core logs the error. The registered
 * reporter, when present, is the backend's Sentry path.
 *
 * @spec TPROV-REQ-15
 */
export function reportCompactionTruncation(notice: CompactionTruncationNotice): void {
  log.error(
    "ConversationManager",
    "Compaction summary failed; the turn kept a truncated window",
    undefined,
    { ...notice },
  )
  try {
    reporter?.(notice)
  } catch {
    // The turn still continues. A broken reporter must not surface to the user.
  }
}
