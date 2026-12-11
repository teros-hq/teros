/**
 * Todo-list review actions. The handlers are unchanged.
 */

import type { Db } from 'mongodb';
import type { McaActionCtx } from '../index';
import type { TodoActionRegistry } from './registry';
import { SYSTEM_ACTOR, resolveActor } from '../todo-log';
import {
  SetReviewerSchema,
  autoplay,
  ensureTodoIndexes,
  isContainer,
  kindOf,
  nodeNotFound,
  nodeSummary,
  nodes,
  notATask,
  notifyReviewer,
  requireTenant,
  resolveAssignee,
  reviewerOf,
  stateOf,
  validateInput,
  writeNode,
} from '../todo';

/**
 * Set the reviewer of a task (TODORV — docs/specs/todo/reviewer.md): the
 * agent or workspace member who reviews it when it enters `review`, or
 * clear it (`reviewer: null`, back to manual validation — nobody evaluates). Empty by
 * default: a task without a reviewer behaves exactly as before. No
 * autoplay trigger — reviewing is not execution; the reviewer is notified
 * when the task enters `review` (see set-state), not on assignment.
 * TODORV-REQ-3 (Pablo, 1-dic-2026): a task ALREADY in `review` is the
 * exception — assigning (or changing) its reviewer starts the new
 * reviewer's round (notifyReviewer), exactly as if it had entered review
 * with them already set; clearing it just ends the round (no orphan).
 * Re-setting the same reviewer is a no-op. Groups: NOT_A_TASK.
 * Scope: findOne / findOneAndUpdate({ workspaceId, nodeId }); the reviewer
 * is checked against this workspace (resolveAssignee).
 * @spec TODORV-REQ-3
 */
export async function setReviewer(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetReviewerSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'reviewer', kindOf(node));
  const current = reviewerOf(node);
  const next = input.reviewer;
  if (!next) {
    if (!current) return { node: nodeSummary(node) };
    const clearActor = await resolveActor(db, wsId, ctx, body);
    const updated = await writeNode(db, wsId, input.nodeId, {
      $set: { reviewer: null, reviewedAt: null },
      log: { text: 'Reviewer removed', actor: clearActor },
    });
    if (!updated) return nodeNotFound(input.nodeId);
    // TODORV-REQ-3: the round belonged to the removed reviewer (a task in
    // review with reviewPending waits for THEM). Clearing the reviewer
    // while it is in review must leave no round waiting for nobody: the
    // next entry (or assignment) starts a fresh one. Guarded: a task that
    // left review (or delivered the round) under us needs no withdrawal.
    if (stateOf(updated) === 'review' && updated.reviewPending === true) {
      await writeNode(db, wsId, input.nodeId, {
        $set: { reviewPending: false },
        guard: { state: 'review', reviewPending: true },
        log: { text: 'Auto: review round withdrawn with the reviewer', actor: SYSTEM_ACTOR },
      });
    }
    return { node: nodeSummary(updated) };
  }
  if (current && current.kind === next.kind && current.id === next.id) return { node: nodeSummary(node) };
  const name = await resolveAssignee(db, wsId, next);
  const setActor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { reviewer: { kind: next.kind, id: next.id }, reviewedAt: Date.now() },
    log: { text: `Reviewer set to ${name}`, actor: setActor },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // TODORV-REQ-3: a task already in review gets its round for the NEW
  // reviewer, exactly as if it had entered review with them set
  // (notifyReviewer is a no-op for a human reviewer). A task not in
  // review keeps the old behaviour: the round comes when it enters.
  if (stateOf(updated) === 'review') void notifyReviewer(db, wsId, updated);
  return { node: nodeSummary(updated) };
}


/** @spec UTT-REQ-1 */
export function registerReviewActions(registry: TodoActionRegistry): void {
  registry.register('set-reviewer', setReviewer);
}
