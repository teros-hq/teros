/**
 * Autoplay review. Methods of TodoAutoplayService, moved unchanged.
 * `self` is the service. Behaviour is the same.
 */

import { writeNode, writeStateTransition, type TodoNode } from '../../mca-actions/todo';
import { SYSTEM_ACTOR } from '../../mca-actions/todo-log';
import { actorFromLogActor, emitTaskBlocked } from '../todo-event-emitters';
import { getMcaActionDeps } from '../../mca-actions';
import { COLLECTIONS, collection } from '../../db';
import { reviewStartFailedReason, startErrorText } from './policy';
import { buildTodoReviewMessage, buildTodoReviewRoundMessage } from './messages';
import { SYSTEM_SENDER, type TodoAutoplayService } from '../todo-autoplay-service';
import type { ChannelManager } from '../channel-manager';

/**
 * Deliver a task's review round to its agent reviewer (APO-REQ-6):
 *   - claim the round (`reviewPending` true → false, conditioned on the task
 *     still being in review with this reviewer and the same review
 *     conversation), so two cycles never deliver it twice;
 *   - first round (or a reviewer other than the one of the stored review
 *     conversation): create a headless conversation of the reviewer owned
 *     by the billing user, named "Review: <task>", and store it in
 *     `reviewChannelId` ("Linked review conversation"); later rounds reuse it;
 *   - save the review message (the task, its instructions, its output and
 *     what to do; on a later round, the new round) from the Teros sender and
 *     wake the reviewer with it ('autorun');
 *   - broadcast the node.
 * A failed conversation creation gives the round back (logged with the
 * error's text) for the next cycle, up to the start-failure cap
 * (TODOAP-REQ-32): the cap-th failure is logged too and blocks the task
 * with the reason "The review could not be started with <reviewer>"
 * (APO-REQ-8); unblocking it returns it to review with a new round.
 * Single-flight per task. Returns the updated task, or null.
 * @spec APO-REQ-6
 * @spec APO-REQ-8
 */
export async function startReviewRound(self: TodoAutoplayService, 
    workspaceId: string,
    node: TodoNode,
    agentId: string,
    billingUserId: string,
  ): Promise<TodoNode | null> {
  const key = `${workspaceId}:${node.nodeId}:review`;
  if (self.starting.has(key)) return null;
  self.starting.add(key);
  try {
    return await self.startReviewRoundOnce(workspaceId, node, agentId, billingUserId);
  } finally {
    self.starting.delete(key);
  }
}


/** @spec APO-REQ-6 */
export async function startReviewRoundOnce(self: TodoAutoplayService, 
    workspaceId: string,
    node: TodoNode,
    agentId: string,
    billingUserId: string,
  ): Promise<TodoNode | null> {
  const agent = await collection(self.db, COLLECTIONS.agents).findOne(
    { agentId },
    { projection: { name: 1, fullName: 1 } },
  );
  const agentName = (agent?.name as string) || (agent?.fullName as string) || agentId;
  // The review conversation is the reviewer's: a task whose reviewer changed
  // since its last round gets a new one for the current reviewer.
  const previous = typeof node.reviewChannelId === 'string' ? node.reviewChannelId : null;
  const ownChannel =
    previous !== null &&
    (await collection(self.db, COLLECTIONS.channels).countDocuments({ channelId: previous, agentId })) > 0;
  const firstRound = !ownChannel;
  const claimed = await writeNode(self.db, workspaceId, node.nodeId, {
    $set: { reviewPending: false },
    guard: {
      state: 'review',
      reviewPending: true,
      'reviewer.kind': 'agent',
      'reviewer.id': agentId,
      reviewChannelId: previous,
    },
    log: {
      text: firstRound ? `Autoplay: review started by ${agentName}` : `Autoplay: review round sent to ${agentName}`,
      actor: SYSTEM_ACTOR,
    },
  });
  if (!claimed) return null; // delivered or changed under us

  let linked: TodoNode = claimed;
  if (firstRound) {
    try {
      const channel = await self.channelManager.createChannel(
        billingUserId,
        agentId,
        { name: `Review: ${node.text}` },
        { workspaceId, headless: true },
      );
      const written = await writeNode(self.db, workspaceId, node.nodeId, {
        $set: { reviewChannelId: channel.channelId },
        guard: { reviewChannelId: previous },
        log: { text: 'Linked review conversation', actor: SYSTEM_ACTOR },
      });
      if (!written) throw new Error(`task ${node.nodeId} changed while linking its review conversation`);
      linked = written;
    } catch (err) {
      console.error(`[TodoAutoplayService] Autoplay: review start failed for task ${node.nodeId}:`, err);
      const attempt = (typeof node.startFailCount === 'number' ? node.startFailCount : 0) + 1;
      const error = startErrorText(err);
      const again = attempt < self.startFailCap;
      const back = await writeNode(self.db, workspaceId, node.nodeId, {
        $set: { startFailCount: attempt, ...(again ? { reviewPending: true } : {}) },
        guard: { state: 'review', reviewChannelId: previous },
        log: {
          text: `Autoplay: review start failed (attempt ${attempt}/${self.startFailCap}): ${error}`,
          actor: SYSTEM_ACTOR,
        },
      });
      if (!back) return null; // changed under us — leave it alone
      // APO-REQ-8: the cap-th failure blocks the task instead of leaving it
      // in review with no round; unblocking returns it to review.
      if (again) await self.broadcastNodeChanged(workspaceId, back, 'review-start');
      else await self._blockReviewStartFailedTask(workspaceId, back, agentName);
      return null;
    }
  }
  const channelId = linked.reviewChannelId as string;
  const message = firstRound
    ? buildTodoReviewMessage(linked, { path: await self.pathOf(workspaceId, linked) })
    : buildTodoReviewRoundMessage(linked);
  await self.channelManager.saveMessage({
    messageId: self.channelManager.createMessageId(),
    channelId,
    role: 'user' as const,
    userId: billingUserId,
    sender: SYSTEM_SENDER,
    content: { type: 'text' as const, text: message },
    timestamp: new Date().toISOString(),
  } as Parameters<ChannelManager['saveMessage']>[0]);
  if (self.wakeUpCallback) {
    self.wakeUpCallback(channelId, agentId, message, 'autorun').catch((err) => {
      console.error(`[TodoAutoplayService] review wakeUpCallback error for task ${node.nodeId}:`, err);
    });
  } else {
    console.warn(`[TodoAutoplayService] wakeUpCallback not set — review of ${node.nodeId} saved but reviewer not notified`);
  }
  await self.broadcastNodeChanged(workspaceId, linked, 'review-start');
  console.log(
    `[TodoAutoplayService] ${firstRound ? 'Started review' : 'Sent review round'} of task ${node.nodeId} to ${agentId} via channel ${channelId}`,
  );
  return linked;
}


/**
 * Scheduler review round: the workspace owner is the billing user; without
 * one, the round is left waiting.
 * @spec APO-REQ-6
 */
export async function _reviewForRunner(self: TodoAutoplayService, workspaceId: string, node: TodoNode, agentId: string): Promise<void> {
  const ownerUserId = await self._ownerOf(workspaceId);
  if (!ownerUserId) {
    console.error(
      `[TodoAutoplayService] Cannot review task ${node.nodeId}: workspace ${workspaceId} has no ownerId — skipping to avoid unattributed billing`,
    );
    return;
  }
  await self.startReviewRound(workspaceId, node, agentId, ownerUserId);
}


/**
 * Review start-failure cap reached (TODOAP-REQ-32): the task moves from
 * `review` to `blocked` with the reason "The review could not be started
 * with <reviewer>", broadcast and told to every `todo.task_blocked`
 * subscriber. The transition remembers it was blocked from review, so
 * unblocking it returns it there with a new round (APO-REQ-8).
 * @spec APO-REQ-8
 */
export async function _blockReviewStartFailedTask(self: TodoAutoplayService, workspaceId: string, node: TodoNode, reviewerName: string): Promise<void> {
  const reason = reviewStartFailedReason(reviewerName);
  const updated = await writeStateTransition(self.db, workspaceId, node, 'blocked', {
    reason,
    actor: SYSTEM_ACTOR,
  });
  if (!updated) return; // raced with a concurrent change — leave it alone
  console.error(
    `[TodoAutoplayService] Blocked task ${node.nodeId} after ${self.startFailCap} failed review starts with ${reviewerName}`,
  );
  await self.broadcastNodeChanged(workspaceId, updated, 'set-state');
  {
    const svc = getMcaActionDeps().todoSubscriptions;
    if (svc) {
      try {
        emitTaskBlocked(svc, workspaceId, updated, 'review', reason, actorFromLogActor(SYSTEM_ACTOR));
      } catch (err) {
        console.error(`[TodoAutoplayService] task_blocked emission failed for ${node.nodeId}:`, err);
      }
    }
  }
}


/**
 * Reset `reviewRunning` on tasks whose review conversation is not running
 * (the turn's finally never ran: crash, restart mid-turn), and broadcast
 * each one.
 * @spec TODOAP-REQ-39
 */
export async function _cleanupZombieReviews(self: TodoAutoplayService): Promise<void> {
  try {
    const candidates = await self.nodes()
      .find({ reviewRunning: true })
      .project<Pick<TodoNode, 'nodeId' | 'workspaceId' | 'reviewChannelId'>>({
        _id: 0,
        nodeId: 1,
        workspaceId: 1,
        reviewChannelId: 1,
      })
      .toArray();
    if (candidates.length === 0) return;
    const withChannel = candidates.filter((c) => typeof c.reviewChannelId === 'string');
    const runningChannels = await collection(self.db, COLLECTIONS.channels)
      .find({ channelId: { $in: withChannel.map((c) => c.reviewChannelId) }, running: true })
      .project<{ channelId: string }>({ channelId: 1 })
      .toArray();
    const live = new Set(runningChannels.map((c) => c.channelId));
    for (const zombie of candidates) {
      if (typeof zombie.reviewChannelId === 'string' && live.has(zombie.reviewChannelId)) continue;
      const updated = await writeNode(self.db, zombie.workspaceId, zombie.nodeId, {
        $set: { reviewRunning: false },
        guard: { reviewRunning: true },
      });
      if (updated) await self.broadcastNodeChanged(zombie.workspaceId, updated, 'set-running');
    }
  } catch (err) {
    console.error('[TodoAutoplayService] Zombie review cleanup error:', err);
  }
}

