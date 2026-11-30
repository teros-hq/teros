/**
 * Task states: order, colours and allowed transitions (task-states spec §7
 * without the reviewer role — mirrors STATE_TRANSITIONS in packages/backend/src/mca-actions/todo.ts).
 * `cancelled` (Pablo, 2026-10-30): reachable from every open state, reopens
 * to pending, leaves the day plan and is ignored by autoplay.
 */
import type { BlockedFrom, NodeState } from "./types"

export const STATE_ORDER: NodeState[] = ["planning", "pending", "working", "blocked", "review", "done", "cancelled"]

export const STATE_TRANSITIONS: Record<NodeState, NodeState[]> = {
  planning: ["pending", "cancelled"],
  pending: ["working", "done", "planning", "cancelled"],
  working: ["review", "blocked", "pending", "done", "cancelled"],
  // A blocked task returns to the state it was blocked from: allowedTransitionsOf.
  blocked: ["working", "review", "planning", "cancelled"],
  review: ["done", "working", "blocked", "cancelled"],
  done: ["working"],
  cancelled: ["pending"],
}

/**
 * The states a task may move to from its state: STATE_TRANSITIONS, except that
 * a blocked task unblocks only to the state it was blocked from — review for a
 * task blocked while in review, working for one blocked while working.
 * Mirrors allowedTransitionsOf in packages/backend/src/mca-actions/todo.ts.
 * @spec APO-REQ-8
 */
export function allowedTransitionsOf(node: { state: NodeState; blockedFrom: BlockedFrom | null }): NodeState[] {
  if (node.state !== "blocked") return STATE_TRANSITIONS[node.state]
  return STATE_TRANSITIONS.blocked.filter((to) => (to !== "working" && to !== "review") || to === node.blockedFrom)
}

// State colours are theme tokens: `useTd().st[state]` (ui/tokens.ts).

/** Open = neither finished (done) nor called off (cancelled). */
export const isOpenState = (s: NodeState | null | undefined) => s != null && s !== "done" && s !== "cancelled"
