/**
 * The stored decision and the small rules that need no database
 * (docs/specs/core/decisions.md).
 */
import type {
  DecisionAsk,
  DecisionDecider,
  DecisionDocument,
  DecisionOrigin,
  DecisionPiece,
  DecisionStatus,
  DecisionValue,
} from "@teros/shared"

export interface DecisionActor {
  kind: "user" | "agent"
  id: string
}

export interface DecisionTalkEntry {
  from: "person" | "agent"
  id: string
  text: string
  audio?: { url: string; seconds: number }
  files: { name: string; url: string }[]
  at: Date
}

export interface DecisionAnswer {
  /** Null when the person answered in their own words. */
  value: DecisionValue | null
  /** The option chosen, or how the agent read the person's words. */
  decided: string
  result: string
  rejected: boolean
  by: DecisionActor
  at: Date
  settlesAt: Date
}

/** @spec DECI-REQ-1 */
export interface DecisionRecord {
  workspaceId: string
  decisionId: string
  status: DecisionStatus
  question: string
  questionKey: string
  context: string
  /** Null when an agent took it by itself: nobody was asked. */
  ask: DecisionAsk | null
  /** Questions this one had before the agent asked again (DECI-REQ-13). */
  askedBefore: { ask: DecisionAsk; piece: DecisionPiece | null }[]
  piece: DecisionPiece | null
  documents: DecisionDocument[]
  irreversible: boolean
  topicId: string | null
  proposedBy: DecisionActor
  origin: DecisionOrigin
  talk: DecisionTalkEntry[]
  answer: DecisionAnswer | null
  discarded: { label: string; reason: string }[]
  replaces: string | null
  replacedBy: string | null
  /** The answer has not reached the task or the conversation yet. */
  undelivered: boolean
  leaseUntil: Date
  createdAt: Date
  updatedAt: Date
  resolvedAt: Date | null
}

export interface DecisionTopicRecord {
  workspaceId: string
  topicId: string
  name: string
  nameKey: string
  decider: DecisionDecider | null
  peopleOnly: boolean
  createdAt: Date
  updatedAt: Date
}

export type DecisionErrorCode =
  | "INVALID_PROPOSAL"
  | "ALREADY_OPEN"
  | "NOT_FOUND"
  | "ACCESS_DENIED"
  | "NOT_DECIDER"
  | "ALREADY_ANSWERED"
  | "NOT_ANSWERED"
  | "RESOLVED"
  | "INVALID_ANSWER"
  | "NOTHING_SAID"
  | "MUST_ASK_AGAIN"
  | "TAKEN_BY_PERSON"
  | "UNKNOWN_TOPIC"
  | "INVALID_TOPIC"

export class DecisionError extends Error {
  constructor(
    public readonly code: DecisionErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "DecisionError"
  }
}

/** Two questions are the same when they differ only in case, spaces and punctuation. @spec DECI-REQ-3 */
export function textKey(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
}

function wallClock(at: Date, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at)
  return Object.fromEntries(
    parts.filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]),
  )
}

/** 9:00 of the next day where the person is. @spec DECI-REQ-14 */
export function nextMorning(now: Date, timeZone: string): Date {
  const today = wallClock(now, timeZone)
  const wanted = Date.UTC(today.year, today.month - 1, today.day + 1, 9)
  let at = wanted
  // Twice: the first pass may land on the other side of a clock change.
  for (let i = 0; i < 2; i++) {
    const seen = wallClock(new Date(at), timeZone)
    at +=
      wanted - Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, seen.second)
  }
  return new Date(at)
}

/** @spec DECI-REQ-14 */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || !value) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value })
    return true
  } catch {
    return false
  }
}
