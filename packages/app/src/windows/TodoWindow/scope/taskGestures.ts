/**
 * One gesture, one effect (TASKW-REQ-16): what moving a task to a state
 * means — the question asked first, if any — and the backend write each
 * answer runs. The Tree, the Board, For you, Today and the task panel all
 * decide and write through these functions; none keeps a copy.
 *
 * The rules are the tree's (UTTV-REQ-2, UTTV-REQ-6): the allowed transitions
 * of allowedTransitionsOf; blocking asks for a reason; unblocking (blocked →
 * the state it was blocked from, working or review — APO-REQ-8) asks for the reply; sending back from review asks for a note;
 * completing a task with open tasks below it asks "complete all / only this
 * one". Nothing starts an agent: moving an agent's pending task to working is
 * a plain state change, which the backend turns into a wait at the head of
 * the agent's autoplay queue (APO-REQ-1, APO-REQ-2).
 */
import { allowedTransitionsOf, STATE_TRANSITIONS } from "../model/states"
import { openTasksBelow, type TreeIndex } from "../model/tree"
import type { NodeState, TreeNode } from "../model/types"

/**
 * @spec TASKW-REQ-16
 * @spec UTTV-REQ-2
 */
export type Gesture =
  /** Its own state: nothing changes. */
  | { kind: "none" }
  /** Not an allowed transition: nothing changes, with the states it may move to. */
  | { kind: "refused"; from: NodeState; to: NodeState; allowed: NodeState[] }
  /** Blocking asks for the reason first. */
  | { kind: "askReason" }
  /** Unblocking (blocked → the state it was blocked from) asks for the reply first. */
  | { kind: "askReply" }
  /** Sending back from review (review → working) asks for the note first. */
  | { kind: "askNote" }
  /** Completing with open tasks below asks "complete all / only this one" first. */
  | { kind: "askComplete"; open: TreeNode[] }
  | { kind: "set"; to: NodeState }

/** The answer to a gesture's question. @spec TASKW-REQ-16 */
export type Answer = { reason: string } | { reply: string } | { note: string } | { all: boolean }

/** A backend write of the todo-list app. */
export interface TaskWrite {
  tool: "set-state" | "toggle-complete" | "add-node"
  input: Record<string, unknown>
}

/**
 * What moving `node` to `to` asks for.
 * @spec TASKW-REQ-16
 * @spec UTTV-REQ-2
 * @spec UTTV-REQ-6
 * @spec APO-REQ-8
 * @spec APO-REQ-1
 */
export function decideMove(
  index: TreeIndex,
  node: Pick<TreeNode, "nodeId" | "state" | "blockedFrom" | "assignee">,
  to: NodeState,
): Gesture {
  const from = node.state
  if (from === null || from === to) return { kind: "none" }
  const allowed = allowedTransitionsOf({ state: from, blockedFrom: node.blockedFrom })
  if (!allowed.includes(to)) return { kind: "refused", from, to, allowed }
  if (to === "blocked") return { kind: "askReason" }
  if (from === "blocked" && to === node.blockedFrom) return { kind: "askReply" }
  if (from === "review" && to === "working") return { kind: "askNote" }
  if (to === "done") {
    const open = openTasksBelow(index, node.nodeId)
    if (open.length > 0) return { kind: "askComplete", open }
  }
  return { kind: "set", to }
}

/**
 * The write a gesture runs: directly for `set`, with its answer
 * for the ones that ask; null when it changes nothing or the answer is missing.
 * @spec TASKW-REQ-16
 */
export function gestureWrite(nodeId: string, to: NodeState, g: Gesture, answer?: Answer): TaskWrite | null {
  switch (g.kind) {
    case "set":
      return { tool: "set-state", input: { nodeId, state: to } }
    case "askReason":
      return answer && "reason" in answer ? { tool: "set-state", input: { nodeId, state: "blocked", reason: answer.reason } } : null
    case "askReply":
      return answer && "reply" in answer ? { tool: "set-state", input: { nodeId, state: to, reply: answer.reply } } : null
    case "askNote":
      return answer && "note" in answer ? { tool: "set-state", input: { nodeId, state: "working", reply: answer.note } } : null
    case "askComplete":
      if (!answer || !("all" in answer)) return null
      // "Complete all": the task and everything below it; "only this one": the task alone.
      return answer.all ? { tool: "toggle-complete", input: { nodeId } } : { tool: "set-state", input: { nodeId, state: "done" } }
    default:
      return null
  }
}

/**
 * Whether a list offers "complete" on a task: its state may move to done.
 * @spec TASKW-REQ-16
 */
export function canComplete(node: Pick<TreeNode, "kind" | "state">): boolean {
  return node.kind === "task" && node.state !== null && STATE_TRANSITIONS[node.state].includes("done")
}

/**
 * A new task: in planning, except from the Board's Pending column (TASKW-REQ-8).
 * @spec TASKW-REQ-16
 */
export function createWrite(parentId: string | null, text: string, state: "planning" | "pending" = "planning"): TaskWrite {
  return { tool: "add-node", input: { parentId, text, kind: "task", state } }
}
