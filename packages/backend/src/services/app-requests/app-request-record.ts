/** The stored request of an app and the rules that need no database (docs/specs/core/requests.md). */
import type { AppRequestStatus, AppRequestStep } from "@teros/shared"
import type { McpCatalogEntry } from "../../types/database"

/** An agent that cannot go on without the app, in the conversation where it asked. */
export interface AppRequestAsker {
  agentId: string
  channelId: string
  /** The task of that conversation. */
  nodeId: string | null
  /** Null when the tool that asked takes none (`show-app-auth`). */
  reason: string | null
  /** The request this conversation was given: it may have moved to another one since. */
  asked: string
  at: Date
  /** The agent already knows how it ended. */
  told: boolean
}

export interface AppRequestWords {
  text: string
  audio?: { url: string; seconds: number }
  files: { name: string; url: string }[]
}

/** @spec PREQ-REQ-3, PREQ-REQ-4 */
export interface AppRequestRecord {
  workspaceId: string
  requestId: string
  /** The person it waits for. */
  userId: string
  mcaId: string
  appName: string
  /** Only this installation will do (`show-app-auth`); null when any of the app does. */
  onlyAppId: string | null
  status: AppRequestStatus
  askers: AppRequestAsker[]
  /** What was missing when it was last looked at. The card works it out again. */
  step: AppRequestStep["kind"]
  connects: boolean
  /** The person pressed the button: with this app, whoever had asked by then gets access. */
  pressed: { by: string; appId: string; at: Date } | null
  /** Who closed it. */
  by: string | null
  said: AppRequestWords | null
  undelivered: boolean
  /** Something is being done with it until then. */
  busyUntil: Date
  createdAt: Date
  updatedAt: Date
  resolvedAt: Date | null
}

export type AppRequestErrorCode =
  | "INVALID_REQUEST"
  | "AMBIGUOUS_APP"
  | "ALREADY_REFUSED"
  | "NOT_FOUND"
  | "ACCESS_DENIED"
  | "NO_WRITE_ACCESS"
  | "CLOSED"
  | "BUSY"
  | "CHOOSE_ACCOUNT"
  | "INSTALL_FAILED"

export class AppRequestError extends Error {
  constructor(
    public readonly code: AppRequestErrorCode,
    message: string,
  ) {
    super(message)
    this.name = "AppRequestError"
  }
}

const words = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

/**
 * The apps of the catalog that a name or an id fits: the exact ones, or else
 * those whose name has those words in it. @spec PREQ-REQ-2
 */
export function appsThatFit(
  catalog: readonly Pick<McpCatalogEntry, "mcaId" | "name">[],
  app: string,
): string[] {
  const byId = catalog.find((e) => e.mcaId === app.trim())
  if (byId) return [byId.mcaId]
  const wanted = words(app)
  if (!wanted) return []
  const exact = catalog.filter((e) => words(e.name) === wanted)
  const fits = exact.length
    ? exact
    : catalog.filter((e) => ` ${words(e.name)} `.includes(` ${wanted} `))
  return fits.map((e) => e.mcaId)
}
