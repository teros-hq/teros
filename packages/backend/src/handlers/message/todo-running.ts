/**
 * The `running` flag of a To Do task (docs/specs/todo/autoplay/spec.md,
 * TODOAP-REQ-8): true exactly while an agent turn runs in the task's linked
 * conversation. Called by MessageHandler.processAgentResponse next to the
 * board's updateTaskRunning — `true` when the turn starts, `false` in its
 * finally.
 *
 * The task is looked up by its conversation (`channelId`) inside the
 * conversation's workspace. A channel that is a task's review conversation
 * (`reviewChannelId`) sets that task's `reviewRunning` instead
 * (TODOAP-REQ-39). Each actual change is broadcast as
 * `todo_node_changed` to every member of the workspace. A change to false
 * does NOT run the scheduling cycle (TODOAP-REQ-18): a task the agent left
 * `working` is re-woken by the next periodic cycle, so a one-slot runner stays
 * on it. A channel linked to no task is a no-op.
 */

import type { StrategyId } from '@teros/core';
import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../../db';
import { getMcaActionDeps } from '../../mca-actions';
import { type PendingApproval, type TodoNode, writeNode, writeStateTransition } from '../../mca-actions/todo';
import { SYSTEM_ACTOR } from '../../mca-actions/todo-log';
import { waitingForAnswer } from '../../services/task-waits';
import type { TodoAutoplayService } from '../../services/todo-autoplay-service';
import { actorFromLogActor, emitTaskBlocked, emitTaskStarted } from '../../services/todo-event-emitters';
import type { TodoSubscriptionService } from '../../services/todo-subscription-service';

/**
 * Set the running flag of the task linked to `channelId`. Returns the updated
 * task, or null when no task is linked or the flag already had that value.
 * @spec TODOAP-REQ-8, TODOAP-REQ-18
 */
export async function updateTodoNodeRunning(
  db: Db,
  autoplay: TodoAutoplayService,
  channelId: string,
  running: boolean,
): Promise<TodoNode | null> {
  const channel = await collection(db, COLLECTIONS.channels).findOne(
    { channelId },
    { projection: { _id: 0, workspaceId: 1 } },
  );
  const workspaceId = channel?.workspaceId;
  if (typeof workspaceId !== 'string' || workspaceId === '') return null;

  const updated = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOneAndUpdate(
    { workspaceId, channelId, running: running ? { $ne: true } : true },
    { $set: { running, updatedAt: Date.now() } },
    { returnDocument: 'after' },
  );
  if (updated) {
    await autoplay.broadcastNodeChanged(workspaceId, updated, 'set-running');
    return updated;
  }

  // The channel may be a task's review conversation instead (TODOAP-REQ-39).
  return updateTodoNodeReviewRunning(db, autoplay, workspaceId, channelId, running);
}

/**
 * The task the conversation `channelId` runs or reviews, or null: a task node of
 * its workspace has it as `channelId` (the work conversation) or as
 * `reviewChannelId` (the review conversation). One query, served by the
 * `workspaceId_1_channelId_1` and `workspaceId_1_reviewChannelId_1` indexes.
 * @spec TODOAP-REQ-19
 */
export async function taskOfConversation(
  db: Db,
  workspaceId: string,
  channelId: string,
): Promise<{ id: string } | null> {
  const node = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOne(
    { $or: [{ workspaceId, channelId }, { workspaceId, reviewChannelId: channelId }] },
    { projection: { _id: 0, nodeId: 1 } },
  );
  return node ? { id: node.nodeId } : null;
}

/**
 * Set the `reviewRunning` flag of the task whose review conversation is
 * `channelId`: true while a turn of the reviewer runs in it, and only while
 * the task is in review. Returns the updated task, or null when no task has
 * that review conversation or the flag already had that value.
 * @spec TODOAP-REQ-39
 */
async function updateTodoNodeReviewRunning(
  db: Db,
  autoplay: TodoAutoplayService,
  workspaceId: string,
  channelId: string,
  running: boolean,
): Promise<TodoNode | null> {
  const updated = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOneAndUpdate(
    running
      ? { workspaceId, reviewChannelId: channelId, state: 'review', reviewRunning: { $ne: true } }
      : { workspaceId, reviewChannelId: channelId, reviewRunning: true },
    { $set: { reviewRunning: running, updatedAt: Date.now() } },
    { returnDocument: 'after' },
  );
  if (!updated) return null;

  await autoplay.broadcastNodeChanged(workspaceId, updated, 'set-running');
  return updated;
}

async function workspaceOfChannel(db: Db, channelId: string): Promise<string | null> {
  const channel = await collection(db, COLLECTIONS.channels).findOne(
    { channelId },
    { projection: { _id: 0, workspaceId: 1 } },
  );
  const workspaceId = channel?.workspaceId;
  return typeof workspaceId === 'string' && workspaceId !== '' ? workspaceId : null;
}

function emitTodoEvent(nodeId: string, emit: (svc: TodoSubscriptionService) => void): void {
  const svc = getMcaActionDeps().todoSubscriptions;
  if (!svc) return;
  try {
    emit(svc);
  } catch (err) {
    console.error(`[todo-running] to-do event emission failed for ${nodeId}:`, err);
  }
}

export function conversationTurnPolicy(
  channel: { headless?: boolean; originChannelId?: string | null },
  taskRun: boolean,
): { canAskLater: boolean; strategy: StrategyId } {
  const observed = (channel.originChannelId ?? null) !== null;
  return {
    canAskLater: observed || taskRun,
    strategy: channel.headless === true && !taskRun ? 'post_turn_fifo' : 'boundary_aware',
  };
}

export async function isTaskWorkConversation(db: Db, workspaceId: string, channelId: string): Promise<boolean> {
  const node = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOne(
    { workspaceId, channelId },
    { projection: { _id: 1 } },
  );
  return node !== null;
}

export async function resumeBlockedTask(
  db: Db,
  autoplay: TodoAutoplayService,
  channelId: string,
  log: string,
): Promise<TodoNode | null> {
  const workspaceId = await workspaceOfChannel(db, channelId);
  if (!workspaceId) return null;
  const node = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOne({
    workspaceId,
    channelId,
    state: 'blocked',
    blockedFrom: 'working',
  });
  if (!node) return null;
  // Only the answer unblocks a task that waits for a decision or an app (DECI-REQ-4, PREQ-REQ-3).
  if ((await waitingForAnswer(db, workspaceId, [node.nodeId])).size > 0) return null;
  const updated = await writeStateTransition(db, workspaceId, node, 'working', { log, actor: SYSTEM_ACTOR });
  if (!updated) return null;
  await autoplay.broadcastNodeChanged(workspaceId, updated, 'set-state');
  emitTodoEvent(updated.nodeId, (svc) =>
    emitTaskStarted(svc, workspaceId, updated, 'blocked', actorFromLogActor(SYSTEM_ACTOR)),
  );
  return updated;
}

export function approvalReason(approvals: PendingApproval[]): string {
  const tools = [...new Set(approvals.map((a) => a.toolName))];
  return `Waiting for your approval to use ${tools.join(', ')}`;
}

export async function blockTaskForApproval(
  db: Db,
  autoplay: TodoAutoplayService,
  channelId: string,
  approval: PendingApproval,
): Promise<TodoNode | null> {
  const workspaceId = await workspaceOfChannel(db, channelId);
  if (!workspaceId) return null;
  const node = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOne({
    workspaceId,
    channelId,
    state: { $in: ['working', 'blocked'] },
  });
  if (!node) return null;
  const current = node.pendingApprovals ?? [];
  if (node.state === 'blocked' && current.length === 0) return null;
  const approvals = [...current.filter((a) => a.requestId !== approval.requestId), approval];
  const reason = approvalReason(approvals);

  if (node.state === 'working') {
    const blocked = await writeStateTransition(db, workspaceId, node, 'blocked', { reason, actor: SYSTEM_ACTOR });
    if (!blocked) return null;
    const updated =
      (await writeNode(db, workspaceId, node.nodeId, {
        $set: { pendingApprovals: approvals },
        guard: { state: 'blocked', blockedReason: reason },
      })) ?? blocked;
    await autoplay.broadcastNodeChanged(workspaceId, updated, 'set-state');
    emitTodoEvent(updated.nodeId, (svc) =>
      emitTaskBlocked(svc, workspaceId, updated, 'working', reason, actorFromLogActor(SYSTEM_ACTOR)),
    );
    return updated;
  }

  const updated = await writeNode(db, workspaceId, node.nodeId, {
    $set: { pendingApprovals: approvals, blockedReason: reason },
    guard: { state: 'blocked' },
    log: { text: `Blocked: ${reason}`, actor: SYSTEM_ACTOR },
  });
  if (!updated) return null;
  await autoplay.broadcastNodeChanged(workspaceId, updated, 'set-state');
  return updated;
}

export async function settleTaskApproval(
  db: Db,
  autoplay: TodoAutoplayService,
  channelId: string,
  requestId: string,
): Promise<TodoNode | null> {
  const workspaceId = await workspaceOfChannel(db, channelId);
  if (!workspaceId) return null;
  const updated = await collection<TodoNode>(db, COLLECTIONS.todoNodes).findOneAndUpdate(
    { workspaceId, channelId, 'pendingApprovals.requestId': requestId },
    { $pull: { pendingApprovals: { requestId } }, $set: { updatedAt: Date.now() } },
    { returnDocument: 'after' },
  );
  if (!updated) return null;
  await autoplay.broadcastNodeChanged(workspaceId, updated, 'set-state');
  return updated;
}
