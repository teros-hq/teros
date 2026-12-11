/**
 * Autoplay policy: what may start, in what order, and the caps that stop a loop.
 *
 * Start conditions (TODOAP-REQ-3, TODOAP-REQ-22, TODOAP-REQ-33, APO-REQ-6),
 * queue order (TODOAP-REQ-25, APO-REQ-2), and the step limits that block a
 * task instead of retrying forever (TODOAP-REQ-7, TODOAP-REQ-32, APO-REQ-8).
 * The predicates are unchanged.
 */

import type { Document } from 'mongodb';
import { TASK_KINDS_FILTER, type TodoNode } from '../../mca-actions/todo';

/**
 * The reason a task is blocked with when it reaches the auto-wake cap.
 * @spec TODOAP-REQ-7
 */
export function exhaustedReason(cap: number): string {
  return `Stopped after ${cap} automatic wake-ups without finishing. Reply to continue.`;
}

/**
 * The reason a task is blocked with when its start failed `cap` times in a row.
 * @spec TODOAP-REQ-32
 */
export function startFailedReason(cap: number, error: string): string {
  return `Autoplay start failed ${cap} times: ${error}. Unblock the task to retry.`;
}

/**
 * The reason a task in review is blocked with when its review conversation
 * failed to start `cap` times in a row (APO-REQ-8, TODOAP-REQ-32).
 * @spec APO-REQ-8
 */
export function reviewStartFailedReason(reviewerName: string): string {
  return `The review could not be started with ${reviewerName}`;
}

/**
 * The text of a start failure for the log: the error's message, one line, bounded.
 * @spec TODOAP-REQ-32
 */
export function startErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const line = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join(' · ');
  return line.length > 300 ? `${line.slice(0, 297)}…` : line;
}

/**
 * Today's calendar day on the server, 'YYYY-MM-DD' (the format plannedFor uses).
 * @spec TODOAP-REQ-3
 */
export function todoToday(now: Date = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${m}-${d}`;
}

/**
 * Queue order — the window's top-to-bottom order, used for every ranking the
 * scheduler makes (eligible, unassigned pickups, stuck): `plannedFor` asc
 * (missing last), `dayOrder` asc (nulls last), tree `position` asc, then
 * `nodeId` asc as a stable tie-break.
 * @spec TODOAP-REQ-25
 */
export function byQueueOrder(a: TodoNode, b: TodoNode): number {
  const pa = a.plannedFor || null;
  const pb = b.plannedFor || null;
  if (pa !== pb) {
    if (pa === null) return 1;
    if (pb === null) return -1;
    return pa < pb ? -1 : 1;
  }
  const da = typeof a.dayOrder === 'number' ? a.dayOrder : Number.POSITIVE_INFINITY;
  const db = typeof b.dayOrder === 'number' ? b.dayOrder : Number.POSITIVE_INFINITY;
  if (da !== db) return da < db ? -1 : 1;
  const qa = typeof a.position === 'number' ? a.position : Number.POSITIVE_INFINITY;
  const qb = typeof b.position === 'number' ? b.position : Number.POSITIVE_INFINITY;
  if (qa !== qb) return qa < qb ? -1 : 1;
  return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
}

/**
 * Tree order among tasks with no planned day: `position` asc, then `nodeId`
 * asc as a stable tie-break. The day panel order plays no part.
 * @spec TODOAP-REQ-33
 */
export function byTreeOrder(a: TodoNode, b: TodoNode): number {
  const qa = typeof a.position === 'number' ? a.position : Number.POSITIVE_INFINITY;
  const qb = typeof b.position === 'number' ? b.position : Number.POSITIVE_INFINITY;
  if (qa !== qb) return qa < qb ? -1 : 1;
  return a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0;
}

/**
 * Order among the tasks waiting at the head of the queue: the most recent
 * move first, then the queue order.
 * @spec APO-REQ-2
 */
export function byQueueHead(a: TodoNode, b: TodoNode): number {
  const ha = a.queueHeadAt as number;
  const hb = b.queueHeadAt as number;
  if (ha !== hb) return hb - ha;
  return byQueueOrder(a, b);
}

/**
 * The `plannedFor` filter of a task planned for today or earlier.
 * @spec TODOAP-REQ-3
 */
export function plannedUpTo(today: string): Document {
  return { plannedFor: { $gt: '', $lte: today } };
}

/**
 * The `plannedFor` filter of a task with no planned day: absent, null or empty.
 * @spec TODOAP-REQ-33
 */
export const UNPLANNED: Document = { plannedFor: { $in: [null, ''] } };

/**
 * Filter of the unassigned tasks of a workspace (assignee absent or null).
 * @spec TODOAP-REQ-22
 */
export function unassignedTasks(workspaceId: string): Document {
  return { workspaceId, kind: TASK_KINDS_FILTER, assignee: null };
}

/**
 * Filter of the tasks assigned to an agent in a workspace.
 * @spec TODOAP-REQ-3
 */
export function agentTasks(workspaceId: string, agentId: string): Document {
  return { workspaceId, kind: TASK_KINDS_FILTER, 'assignee.kind': 'agent', 'assignee.id': agentId };
}

/**
 * Filter of the tasks an agent reviews in a workspace.
 * @spec APO-REQ-6
 */
export function reviewedBy(workspaceId: string, agentId: string): Document {
  return { workspaceId, kind: TASK_KINDS_FILTER, 'reviewer.kind': 'agent', 'reviewer.id': agentId };
}
