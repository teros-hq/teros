/**
 * The app an agent asks the person for (docs/specs/core/requests.md), as the
 * backend gives it and the card draws it.
 */
import type { WaitingAgent } from "./waiting"

/** Longest reason an agent may write. @spec PREQ-REQ-2 */
export const APP_REQUEST_REASON_MAX = 240

/** One field of the key of an app, without its value. @spec PREQ-REQ-7 */
export interface AppKeyField {
  name: string
  label: string
  hint: string | null
  required: boolean
}

/** What is missing for every agent that asks to use the app. @spec PREQ-REQ-2 */
export type AppRequestStep =
  /**
   * `connects`: after installing it, the person has to connect it, `inWindow`
   * when it is in a sign-in window and not with a key.
   */
  | { kind: "install"; connects: boolean; inWindow: boolean }
  | {
      kind: "connect"
      appId: string
      /** The fields of its key; null when it is connected in a sign-in window. */
      keys: AppKeyField[] | null
      /** Whose window it is ("Google"); null when it has no name of its own. */
      via: string | null
    }
  /** The accounts of the app that are connected. With more than one the person says which. */
  | { kind: "access"; accounts: { appId: string; name: string }[] }

/** `closed`: the conversations that asked were deleted. */
export type AppRequestStatus = "open" | "done" | "refused" | "said" | "closed"

/** @spec PREQ-REQ-6 */
export interface AppRequestCard {
  requestId: string
  workspaceId: string
  workspaceName: string
  app: { mcaId: string; name: string }
  status: AppRequestStatus
  /** Null once it is closed. */
  step: AppRequestStep | null
  /** What was asked, also once it is closed. */
  asked: { step: AppRequestStep["kind"]; connects: boolean }
  /** The person already pressed the button and something is still missing. @spec PREQ-REQ-8 */
  halfDone: boolean
  /** The whole workspace will use the account of who connects it. @spec PREQ-REQ-7 */
  sharesAccount: boolean
  askers: {
    agent: WaitingAgent
    /** Null when the tool that asked takes none (`show-app-auth`). */
    reason: string | null
    /** Null for who cannot open it. */
    origin: { kind: "conversation"; channelId: string } | { kind: "task"; nodeId: string } | null
  }[]
  /** It waits, or waited, for who looks at it. */
  mine: boolean
  canAnswer: boolean
  /** The words of the person, when they answered with them. */
  said: string | null
  createdAt: number
  resolvedAt: number | null
}

/** The event message that tells a conversation how its request ended. @spec PREQ-REQ-9 */
export const APP_REQUEST_ANSWERED_EVENT = "app_request_answered"
export interface AppRequestAnswered {
  by: { id: string; name: string }
  requestId: string
  app: string
  mcaId: string
  status: "done" | "refused" | "said"
  said: string | null
}
