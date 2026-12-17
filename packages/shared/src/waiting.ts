/**
 * What waits for a person in a workspace (docs/specs/client/waiting-for-you.md).
 * One item is one thing to answer; its card loads the rest.
 */

import type { AppRequestStep } from "./app-requests"

/** Who asks, or who did the work. */
export interface WaitingAgent {
  agentId: string
  name: string
  role: string | null
  avatarUrl: string | null
}

interface WaitingBase {
  /** The same thing has the same id in every read. */
  id: string
  workspaceId: string
  /** Null when no agent is behind it: a task a person gave. */
  agent: WaitingAgent | null
  /** Epoch ms since it waits. */
  since: number
  /** The agent cannot go on until the person answers. */
  stopped: boolean
  /** What is asked, in the words of who asks. The name of the tool in a permission, of the app in a request. */
  title: string
}

/** The tool call whose card asks, as the conversation draws it. */
export interface WaitingToolCall {
  toolCallId: string
  toolName: string
  mcaId?: string
  appId?: string
  input: Record<string, unknown>
  output?: string
  irreversible: boolean
}

/** @spec WAIT-REQ-1 */
export type WaitingItem = WaitingBase &
  (
    | { kind: "decision"; decisionId: string }
    | {
        kind: "permission"
        requestId: string
        channelId: string
        messageId: string
        tool: WaitingToolCall
      }
    | { kind: "form"; channelId: string; messageId: string; tool: WaitingToolCall }
    /** The request of an app. `agent` is the first that asked; all of them are here. @spec PREQ-REQ-10 */
    | {
        kind: "app"
        requestId: string
        mcaId: string
        agents: WaitingAgent[]
        step: AppRequestStep["kind"]
        /** Teros has to install it and the person to connect it afterwards. */
        connects: boolean
      }
    /** A blocked task: the title is why. */
    | { kind: "question"; nodeId: string; task: string; returnsTo: "working" | "review" }
    | { kind: "review"; nodeId: string }
    | { kind: "task"; nodeId: string; plannedFor: string | null }
  )

export type WaitingKind = WaitingItem["kind"]

/** Who is stopped goes first, and inside each group what has waited longest. @spec WAIT-REQ-2 */
export function sortWaiting<T extends { stopped: boolean; since: number; id: string }>(
  items: T[],
): T[] {
  return [...items].sort(
    (a, b) =>
      Number(b.stopped) - Number(a.stopped) || a.since - b.since || a.id.localeCompare(b.id),
  )
}

/**
 * How the log of a task starts the line with what the person said on giving it
 * back to its agent, who reads it when starting. @spec WAIT-REQ-5
 */
export const HANDED_BACK = "Handed back: "
