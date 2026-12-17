/**
 * Autoplay write. Methods of TodoAutoplayService, moved unchanged.
 * `self` is the service. Behaviour is the same.
 */

import type { Document } from 'mongodb';
import { McaActionError } from '../../mca-actions/errors';
import {
  TASK_KINDS_FILTER,
  nodeSummary,
  writeNode,
  writeStateTransition,
  type NodeState,
  type TodoNode,
} from '../../mca-actions/todo';
import { SYSTEM_ACTOR } from '../../mca-actions/todo-log';
import { actorFromLogActor, emitTaskBlocked, emitTaskStarted, emitTaskStateChanged } from '../todo-event-emitters';
import { getMcaActionDeps } from '../../mca-actions';
import { COLLECTIONS, collection } from '../../db';
import { getChannelWorkerRegistry } from '../channel-worker-host';
import type { ChannelManager } from '../channel-manager';
import {
  exhaustedReason,
  startErrorText,
  startFailedReason,
  todoToday,
} from './policy';
import {
  buildTodoInitialMessage,
  buildTodoRewakeMessage,
  buildTodoReviewMessage,
  buildTodoReviewRoundMessage,
} from './messages';
import { SYSTEM_SENDER, type TodoAutoplayRunner, type TodoAutoplayService, type TodoRunnerView } from '../todo-autoplay-service';

/**
 * Set the workspace's global autoplay play/pause. Pausing never interrupts
 * running turns (same rule as a runner's own pause); it only stops the
 * scheduler from starting/re-waking anything. Broadcasts
 * `todo_autoplay_changed` with the global payload to every member; playing
 * runs the cycle for every enabled runner with slots.
 * @spec TODOAP-REQ-30
 */
export async function setGlobalPlay(self: TodoAutoplayService, workspaceId: string, playing: boolean): Promise<boolean> {
  if (playing) {
    // Back to the default: no doc = playing.
    await self.state().deleteOne({ workspaceId, playing: false });
  } else {
    await self.state().updateOne(
      { workspaceId },
      { $set: { playing: false, updatedAt: new Date() } },
      { upsert: true },
    );
  }
  await self.broadcastToMembers(workspaceId, {
    type: 'todo_autoplay_changed',
    workspaceId,
    globalPlaying: playing,
  });
  if (playing) await self.scheduleAllEnabled(workspaceId);
  return playing;
}


/**
 * Send a payload on `todo:${userId}` to the owner and every active member of the workspace.
 * @spec TODOAP-REQ-2
 */
export async function broadcastToMembers(self: TodoAutoplayService, workspaceId: string, payload: Record<string, unknown>): Promise<void> {
  const ws = await collection(self.db, COLLECTIONS.workspaces).findOne(
    { workspaceId },
    { projection: { ownerId: 1 } },
  );
  const members = await collection(self.db, COLLECTIONS.workspaceMembers)
    .find({ workspaceId, status: { $ne: 'pending' } }, { projection: { userId: 1 } })
    .toArray();
  const userIds = new Set<string>();
  if (typeof ws?.ownerId === 'string') userIds.add(ws.ownerId);
  for (const m of members) if (typeof m.userId === 'string') userIds.add(m.userId);
  for (const userId of userIds) {
    self.pubSubService.broadcastToTopic(`todo:${userId}`, payload);
  }
}


/**
 * `todo_node_changed` for a server-side node write (start, running flag,
 * re-wake, exhaustion), same shape as the tool-path broadcast.
 * @spec TODOAP-REQ-8
 */
export async function broadcastNodeChanged(self: TodoAutoplayService, workspaceId: string, node: TodoNode, action: string): Promise<void> {
  const summary = nodeSummary(node);
  if (self.changeNotifier) {
    await self.changeNotifier.emit({
      workspaceId,
      action,
      nodeId: node.nodeId,
      parentId: node.parentId,
      node: summary,
    });
    return;
  }
  await self.broadcastToMembers(workspaceId, {
    type: 'todo_node_changed',
    action,
    nodeId: node.nodeId,
    parentId: node.parentId,
    node: summary,
    timestamp: Date.now(),
  });
}


/** @spec TODOAP-REQ-1 */
export async function upsertRunner(self: TodoAutoplayService, 
    workspaceId: string,
    agentId: string,
    update: Partial<Pick<TodoAutoplayRunner, 'slots' | 'playEnabled' | 'scopeNodeId' | 'pickUnassigned' | 'pickUnplanned'>>,
  ): Promise<TodoAutoplayRunner> {
  const now = new Date();
  const onInsert: Document = { createdAt: now };
  if (update.slots === undefined) onInsert.slots = 0;
  if (update.playEnabled === undefined) onInsert.playEnabled = false;
  // A new runner always carries the field (TODOAP-REQ-33, default false).
  if (update.pickUnplanned === undefined) onInsert.pickUnplanned = false;
  const result = await self.runners().findOneAndUpdate(
    { workspaceId, agentId },
    { $set: { ...update, updatedAt: now }, $setOnInsert: onInsert },
    { upsert: true, returnDocument: 'after' },
  );
  return result ?? ((await self.getRunner(workspaceId, agentId)) as TodoAutoplayRunner);
}


/** @spec TODOAP-REQ-2 */
export async function emitRunnerChanged(self: TodoAutoplayService, workspaceId: string, view: TodoRunnerView, removed = false): Promise<void> {
  await self.broadcastToMembers(workspaceId, {
    type: 'todo_autoplay_changed',
    workspaceId,
    agentId: view.agentId,
    slots: view.slots,
    playEnabled: view.playEnabled,
    activeSlots: view.activeSlots,
    scopeNodeId: view.scopeNodeId,
    scopePath: view.scopePath,
    pickUnassigned: view.pickUnassigned,
    scopeMissing: view.scopeMissing,
    pickUnplanned: view.pickUnplanned,
    ...(removed ? { removed: true } : {}),
  });
}


/**
 * Set a runner's slots (creating it). Slots 0 on a playing runner also
 * turns play off. Broadcasts the change; slots > 0 while playing runs the
 * scheduling cycle.
 * @spec TODOAP-REQ-1
 */
export async function setAgentSlots(self: TodoAutoplayService, workspaceId: string, agentId: string, slots: number): Promise<TodoRunnerView> {
  if (!Number.isInteger(slots) || slots < 0) {
    throw new McaActionError('INVALID_INPUT', 'slots must be an integer >= 0');
  }
  const existing = await self.getRunner(workspaceId, agentId);
  const update: Partial<Pick<TodoAutoplayRunner, 'slots' | 'playEnabled'>> = { slots };
  if (slots === 0 && existing?.playEnabled) update.playEnabled = false;
  const rel = await self.upsertRunner(workspaceId, agentId, update);
  const view = await self.toView(rel);
  await self.emitRunnerChanged(workspaceId, view);
  if (rel.playEnabled && rel.slots > 0) void self.scheduleAgentTasks(workspaceId, agentId);
  return view;
}


/**
 * Turn a runner's play on/off (creating it). Enabling with 0 slots fails
 * with INVALID_STATE. Broadcasts the change; enabling runs the cycle.
 * @spec TODOAP-REQ-1
 */
export async function setAgentPlay(self: TodoAutoplayService, workspaceId: string, agentId: string, enabled: boolean): Promise<TodoRunnerView> {
  if (enabled) {
    const existing = await self.getRunner(workspaceId, agentId);
    if ((existing?.slots ?? 0) === 0) {
      throw new McaActionError(
        'INVALID_STATE',
        'Cannot enable play with 0 slots.',
        409,
        'Give the runner at least one slot first (set-agent-slots).',
      );
    }
  }
  const rel = await self.upsertRunner(workspaceId, agentId, { playEnabled: enabled });
  const view = await self.toView(rel);
  await self.emitRunnerChanged(workspaceId, view);
  if (enabled) void self.scheduleAgentTasks(workspaceId, agentId);
  return view;
}


/**
 * Set a runner's scope (creating it): `scopeNodeId` must be a group of the
 * workspace (else INVALID_INPUT) or null for the whole tree. Broadcasts the
 * change; a playing runner runs the cycle. `pickUnplanned` (TODOAP-REQ-33)
 * is written when given; left out, the runner keeps the value it has.
 * @spec TODOAP-REQ-22
 * @spec TODOAP-REQ-33
 */
export async function setAgentScope(self: TodoAutoplayService, 
    workspaceId: string,
    agentId: string,
    scopeNodeId: string | null,
    pickUnassigned: boolean,
    pickUnplanned?: boolean,
  ): Promise<TodoRunnerView> {
  if (scopeNodeId !== null && !(await self.scopeGroup(workspaceId, scopeNodeId))) {
    throw new McaActionError(
      'INVALID_INPUT',
      `Node "${scopeNodeId}" is not a group of this workspace.`,
      400,
      'Use the nodeId of a group, or null for the whole tree.',
    );
  }
  const rel = await self.upsertRunner(workspaceId, agentId, {
    scopeNodeId,
    pickUnassigned,
    ...(pickUnplanned === undefined ? {} : { pickUnplanned }),
  });
  const view = await self.toView(rel);
  await self.emitRunnerChanged(workspaceId, view);
  if (rel.playEnabled && rel.slots > 0) void self.scheduleAgentTasks(workspaceId, agentId);
  return view;
}


/**
 * Remove a runner (running turns are not interrupted) and broadcast it.
 * @spec TODOAP-REQ-2
 */
export async function removeRelationship(self: TodoAutoplayService, workspaceId: string, agentId: string): Promise<void> {
  await self.runners().deleteOne({ workspaceId, agentId });
  await self.emitRunnerChanged(
    workspaceId,
    {
      agentId,
      name: agentId,
      avatarUrl: null,
      slots: 0,
      playEnabled: false,
      activeSlots: await self.countActive(workspaceId, agentId),
      scopeNodeId: null,
      scopePath: null,
      pickUnassigned: false,
      scopeMissing: false,
      pickUnplanned: false,
    },
    true,
  );
}


/**
 * Demote a leftover working candidate to `pending` (TODOAP-REQ-28): the
 * cycle could not give the task a slot, so `working` would lie — nobody is
 * on it and nobody is about to resume it. A plain state write (NOT
 * writeStateTransition: no ancestor escalation on the way down, and the
 * re-wake count must survive so a task that already churned re-wakes keeps
 * its history) that keeps the day, position, conversation, input/output and
 * log; the task is re-picked by the normal flow. An unplanned task is
 * planned for today — the pickup only takes tasks planned for today or
 * earlier, so leaving it unplanned would park it in `pending` forever (a
 * regression of the TODOAP-REQ-27 intent: never leave a working task behind).
 * The optimistic guard is the shape the cycle selected it by (`working`, no
 * live turn), so a task that changed under us (another start, a state
 * change) is left alone. The `todo.task_state_changed` event fires with the
 * reason, and the node is broadcast like every server-side write.
 * @spec TODOAP-REQ-28
 */
export async function _demoteToPending(self: TodoAutoplayService, workspaceId: string, node: TodoNode): Promise<void> {
  const guard: Document = {
    state: 'working',
    running: { $ne: true },
    ...(typeof node.channelId === 'string' ? { channelId: node.channelId } : { channelId: { $not: { $type: 'string' } } }),
  };
  const updated = await writeNode(self.db, workspaceId, node.nodeId, {
    $set: {
      state: 'pending',
      completed: false,
      blockedReason: null,
      ...(node.plannedFor ? {} : { plannedFor: todoToday() }),
    },
    guard,
    log: { text: 'Autoplay: back to pending — no free slot for this working task', actor: SYSTEM_ACTOR },
  });
  if (!updated) return; // raced with a concurrent change — leave it alone
  console.log(
    `[TodoAutoplayService] Demoted leftover working task ${node.nodeId} to pending (no free slot)`,
  );
  await self.broadcastNodeChanged(workspaceId, updated, 'set-state');
  {
    const svc = getMcaActionDeps().todoSubscriptions;
    if (svc) {
      try {
        emitTaskStateChanged(svc, workspaceId, updated, 'working', 'pending', actorFromLogActor(SYSTEM_ACTOR), {
          reason: 'autoplay: no free slot for this working task',
        });
      } catch (err) {
        console.error(`[TodoAutoplayService] task_state_changed emission failed for ${node.nodeId}:`, err);
      }
    }
  }
}


/**
 * Cap reached: move the task to `blocked` with the exhaustion reason (running false).
 * @spec TODOAP-REQ-7
 */
export async function _blockStuckTask(self: TodoAutoplayService, workspaceId: string, node: TodoNode): Promise<void> {
  const updated = await writeStateTransition(self.db, workspaceId, node, 'blocked', {
    reason: exhaustedReason(self.autoWakeCap),
    actor: SYSTEM_ACTOR,
  });
  if (!updated) return; // raced with a concurrent change
  console.log(
    `[TodoAutoplayService] Auto-blocked task ${node.nodeId} after ${self.autoWakeCap} wakes without progress`,
  );
  await self.broadcastNodeChanged(workspaceId, updated, 'set-state');
}


/**
 * Scheduler start: the workspace owner is the billing user; without one, the
 * task is left untouched. With `claimFor` (an unassigned task, TODOAP-REQ-22)
 * the task is first assigned to that agent in one update conditioned on it
 * still having no assignee; a task already taken is skipped silently.
 * Returns whether the task was started.
 * @spec TODOAP-REQ-5
 */
export async function _startForRunner(self: TodoAutoplayService, workspaceId: string, node: TodoNode, claimFor?: string): Promise<boolean> {
  const ownerUserId = await self._ownerOf(workspaceId);
  if (!ownerUserId) {
    console.error(
      `[TodoAutoplayService] Cannot start task ${node.nodeId}: workspace ${workspaceId} has no ownerId — skipping to avoid unattributed billing`,
    );
    return false;
  }
  let toStart: TodoNode | null = node;
  if (claimFor) {
    toStart = await self._claimUnassigned(workspaceId, node, claimFor);
    if (!toStart) return false;
  }
  return (await self.startTask(workspaceId, toStart, ownerUserId)) !== null;
}


/**
 * The workspace owner (the billing user of scheduler work), or null.
 * @spec TODOAP-REQ-5
 */
export async function _ownerOf(self: TodoAutoplayService, workspaceId: string): Promise<string | null> {
  const ws = await collection(self.db, COLLECTIONS.workspaces).findOne(
    { workspaceId },
    { projection: { ownerId: 1 } },
  );
  return typeof ws?.ownerId === 'string' && ws.ownerId !== '' ? ws.ownerId : null;
}


/**
 * Assign an unassigned pending task to `agentId` atomically (the filter
 * requires no assignee), with the log "Autoplay: picked up by <agent>".
 * Null when another runner (or a person) took it first.
 * @spec TODOAP-REQ-22
 */
export async function _claimUnassigned(self: TodoAutoplayService, workspaceId: string, node: TodoNode, agentId: string): Promise<TodoNode | null> {
  const agent = await collection(self.db, COLLECTIONS.agents).findOne(
    { agentId },
    { projection: { name: 1, fullName: 1 } },
  );
  const agentName = (agent?.name as string) || (agent?.fullName as string) || agentId;
  return writeNode(self.db, workspaceId, node.nodeId, {
    $set: { assignee: { kind: 'agent', id: agentId }, assignedAt: Date.now() },
    guard: { assignee: null, state: 'pending' },
    // The agent takes the task: the pickup is the agent's (TODOLG-REQ-1).
    log: { text: `Autoplay: picked up by ${agentName}`, actor: { kind: 'agent', id: agentId } },
  });
}


/**
 * Start a task for its assignee agent, billing `billingUserId`:
 *   (b) move it to `working` (escalating pending ancestors) with the log
 *       "Autoplay: started by <agent>" and reset the re-wake count;
 *   (c) create a headless conversation owned by the billing user, named
 *       after the task, and link it ("Linked conversation"), or reuse the
 *       linked one;
 *   (d) save the kick-off message from the Teros sender and wake the agent
 *       with it ('autorun');
 *   (e) broadcast the node to every member.
 * If (c) fails the state write is rolled back ("Autoplay: start failed
 * (attempt n/cap): <error>" — the real error text) and null is returned; the
 * cap-th consecutive failure (TODOAP-REQ-32) blocks the task instead of
 * rolling it back. Null also when the task changed under us.
 * @spec TODOAP-REQ-5
 * @spec TODOAP-NFR-2
 */
export async function startTask(self: TodoAutoplayService, workspaceId: string, node: TodoNode, billingUserId: string): Promise<TodoNode | null> {
  const key = `${workspaceId}:${node.nodeId}`;
  if (self.agentRunners?.holds(workspaceId, node.nodeId)) return node;
  if (self.starting.has(key)) return null;
  self.starting.add(key);
  try {
    return await self.startTaskOnce(workspaceId, node, billingUserId);
  } finally {
    self.starting.delete(key);
  }
}


/** @spec TODOAP-REQ-5 */
export async function startTaskOnce(self: TodoAutoplayService, workspaceId: string, node: TodoNode, billingUserId: string): Promise<TodoNode | null> {
  const agentId = node.assignee?.kind === 'agent' ? node.assignee.id : null;
  if (!agentId) return null;
  const agent = await collection(self.db, COLLECTIONS.agents).findOne(
    { agentId },
    { projection: { name: 1, fullName: 1, runner: 1 } },
  );
  const agentName = (agent?.name as string) || (agent?.fullName as string) || agentId;
  const previousState = (node.state ?? 'pending') as NodeState;

  // (b) the state write. Both branches guard on `channelId` being unset when
  // the task was already `working` (an orphaned start, TODOAP-REQ-27), so a
  // race between two cycles loses
  // cleanly instead of opening a second conversation.
  const startLog = `Autoplay: started by ${agentName}`;
  const working =
    previousState === 'working'
      ? await writeNode(self.db, workspaceId, node.nodeId, {
          $set: { autoWakeCount: 0, startFailCount: 0 },
          guard: { state: 'working', channelId: { $not: { $type: 'string' } } },
          log: { text: startLog, actor: SYSTEM_ACTOR },
        })
      : await writeStateTransition(self.db, workspaceId, node, 'working', { log: startLog, actor: SYSTEM_ACTOR });
  if (!working) return null;
  // A failed open (conversation or Claude Code session) rolls the state
  // write back — only while the task still has no conversation, so a start
  // that lost a race to one that DID link a conversation leaves it alone
  // (TODOAP-REQ-27). The failure is counted (TODOAP-REQ-32): the log entry
  // carries the underlying error's text, and the cap-th consecutive failure
  // blocks the task instead of rolling it back — a failed start must never
  // become a silent per-minute retry loop.
  const rollBack = async (error: string): Promise<void> => {
    // The working write above reset the counter: the PRE-start node carries
    // the accumulated count of consecutive failures (TODOAP-REQ-32).
    const count = typeof node.startFailCount === 'number' ? node.startFailCount : 0;
    const attempt = count + 1;
    if (attempt >= self.startFailCap) {
      // The cap-th failure leaves its note too (the real error, like every
      // attempt), then the block transition carries the summary reason.
      await writeNode(self.db, workspaceId, node.nodeId, {
        guard: { state: 'working', channelId: { $not: { $type: 'string' } } },
        log: {
          text: `Autoplay: start failed (attempt ${attempt}/${self.startFailCap}): ${error}`,
          actor: SYSTEM_ACTOR,
        },
      });
      await self._blockStartFailedTask(workspaceId, working, error);
      return;
    }
    const rolledBack = await writeNode(self.db, workspaceId, node.nodeId, {
      $set: {
        ...(previousState === 'working'
          ? {}
          : { state: previousState, completed: previousState === 'done', blockedReason: null }),
        startFailCount: attempt,
        // A task waiting at the head of its queue keeps its place (APO-REQ-2).
        ...(typeof node.queueHeadAt === 'number' && previousState === 'pending' ? { queueHeadAt: node.queueHeadAt } : {}),
      },
      guard: { state: 'working', channelId: { $not: { $type: 'string' } } },
      log: {
        text: `Autoplay: start failed (attempt ${attempt}/${self.startFailCap}): ${error}`,
        actor: SYSTEM_ACTOR,
      },
    });
    if (rolledBack) await self.broadcastNodeChanged(workspaceId, rolledBack, 'start-node');
  };
  // External runner (CCR-REQ-10): no conversation. The registered runner
  // works the task and keeps it in step. The billing user is the owner.
  const external = self.agentRunners?.forAgent(agent as { runner?: string } | null);
  const runnerId = (agent as { runner?: string } | null)?.runner;
  if (typeof runnerId === 'string' && runnerId.length > 0) {
    if (!external) {
      console.error(
        `[TodoAutoplayService] task ${node.nodeId}: agent ${agentId} is a ${runnerId} runner but no runner is wired`,
      );
      await rollBack(`agent ${agentId} is a ${runnerId} runner but no runner is wired`);
      return null;
    }
    try {
      const started = await external.startTask(workspaceId, working, agentId, billingUserId);
      await self.broadcastNodeChanged(workspaceId, started, 'start-node');
      return started;
    } catch (err) {
      console.error(`[TodoAutoplayService] runner ${runnerId}: start failed for task ${node.nodeId}:`, err);
      await rollBack(startErrorText(err));
      return null;
    }
  }

  // (c) the conversation
  let linked: TodoNode | null = working;
  if (!working.channelId) {
    try {
      const channel = await self.channelManager.createChannel(
        billingUserId,
        agentId,
        { name: node.text },
        { workspaceId, headless: true },
      );
      linked = await writeNode(self.db, workspaceId, node.nodeId, {
        $set: { channelId: channel.channelId },
        guard: { channelId: { $not: { $type: 'string' } } },
        log: { text: 'Linked conversation', actor: SYSTEM_ACTOR },
      });
      if (!linked) throw new Error(`task ${node.nodeId} disappeared while linking its conversation`);
    } catch (err) {
      console.error(`[TodoAutoplayService] Autoplay: start failed for task ${node.nodeId}:`, err);
      await rollBack(startErrorText(err));
      return null;
    }
  }
  const channelId = linked.channelId as string;

  // (d) the kick-off message
  const message = buildTodoInitialMessage(linked, { path: await self.pathOf(workspaceId, linked) });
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
      console.error(`[TodoAutoplayService] wakeUpCallback error for task ${node.nodeId}:`, err);
    });
  } else {
    console.warn(`[TodoAutoplayService] wakeUpCallback not set — task ${node.nodeId} started but agent not notified`);
  }

  // (e) the broadcast
  await self.broadcastNodeChanged(workspaceId, linked, 'start-node');
  // todo.task_started (todo/events spec): the autoplay start is a start like
  // any other — subscribed conversations and Automate hear it. The actor is
  // the system (the scheduler), so no self-wake guard applies.
  {
    const svc = getMcaActionDeps().todoSubscriptions;
    if (svc) {
      try {
        emitTaskStarted(svc, workspaceId, linked, previousState, {});
      } catch (err) {
        console.error(`[TodoAutoplayService] task_started emission failed for ${node.nodeId}:`, err);
      }
    }
  }
  console.log(`[TodoAutoplayService] Started task ${node.nodeId} for agent ${agentId} via channel ${channelId}`);
  return linked;
}


/**
 * Start-failure cap reached (TODOAP-REQ-32): the task moves to `blocked`
 * with the error as the reason — visible in the panel, in the log and to
 * every `todo.task_blocked` subscriber — instead of re-queueing a start
 * that just failed. The transition write resets the counters; the retry is
 * manual (unblock or a reply), never the cycle.
 * @spec TODOAP-REQ-32
 * @spec APO-REQ-7
 */
export async function _blockStartFailedTask(self: TodoAutoplayService, workspaceId: string, node: TodoNode, error: string): Promise<void> {
  const reason = startFailedReason(self.startFailCap, error);
  const updated = await writeStateTransition(self.db, workspaceId, node, 'blocked', {
    reason,
    actor: SYSTEM_ACTOR,
  });
  if (!updated) return; // raced with a concurrent change — leave it alone
  console.error(
    `[TodoAutoplayService] Blocked task ${node.nodeId} after ${self.startFailCap} failed starts: ${error}`,
  );
  await self.broadcastNodeChanged(workspaceId, updated, 'set-state');
  {
    const svc = getMcaActionDeps().todoSubscriptions;
    if (svc) {
      try {
        emitTaskBlocked(svc, workspaceId, updated, 'working', reason, actorFromLogActor(SYSTEM_ACTOR));
      } catch (err) {
        console.error(`[TodoAutoplayService] task_blocked emission failed for ${node.nodeId}:`, err);
      }
    }
  }
}


/**
 * A reply nobody wrote: it is told in the conversation as an event with its own
 * card, not as words of the person, and the agent wakes with `prompt`.
 * @spec DECI-REQ-4
 */
export interface ReplyNotice {
  eventType: string;
  eventData: Record<string, unknown>;
  prompt: string;
}

/**
 * Post the operator's reply (or send-back note, already composed by the
 * caller) in the task's conversation as the caller's message. Who wakes
 * the agent (TODOAP-REQ-24): when `task` names an agent with a playing
 * runner (`playEnabled`, `slots > 0`) in the task's workspace, nothing is
 * woken here — the task is already stuck (`working`, `running` false,
 * `autoWakeCount` 0 from the transition) and that runner's cycle runs at
 * once, re-waking it only if a slot is free. Otherwise the conversation's
 * agent is woken at once with the message ('user_message').
 * @spec TODOAP-REQ-36
 * @spec TODOAP-REQ-21
 * @spec TODOAP-REQ-24
 */
export async function deliverReply(self: TodoAutoplayService, 
    channelId: string,
    userId: string,
    text: string,
    task?: { workspaceId: string; nodeId: string; agentId: string | null },
    notice?: ReplyNotice,
  ): Promise<void> {
  const channel = await self.channelManager.getChannel(channelId);
  if (!channel) throw new McaActionError('NOT_FOUND', `Conversation "${channelId}" not found.`, 404);
  const sender = await self.channelManager.getUserSender(userId);
  const message = {
    messageId: self.channelManager.createMessageId(),
    channelId,
    role: notice ? ('system' as const) : ('user' as const),
    userId,
    ...(sender ? { sender } : {}),
    content: notice
      ? {
          type: 'event' as const,
          eventType: notice.eventType,
          eventData: { ...notice.eventData, by: { id: userId, name: sender?.name ?? userId } },
          description: text,
        }
      : { type: 'text' as const, text },
    timestamp: new Date().toISOString(),
  } as Parameters<ChannelManager['saveMessage']>[0];
  await self.channelManager.saveMessage(message);
  if (notice) self.pubSubService.broadcastToTopic(`channel:${channelId}`, { type: 'message', channelId, message });
  if (task?.agentId) {
    const rel = await self.getRunner(task.workspaceId, task.agentId);
    // A runner only holds the reply when a cycle will actually re-wake it:
    // enabled with slots AND the workspace's autoplay globally playing
    // (TODOAP-REQ-30). Globally paused, no cycle runs — wake the agent at
    // once with the reply instead of leaving it stuck unheard.
    if (rel && rel.playEnabled && rel.slots > 0 && (await self.getGlobalPlay(task.workspaceId))) {
      console.log(
        `[TodoAutoplayService] Reply saved for task ${task.nodeId}; left stuck for runner ${task.agentId} (slots honoured)`,
      );
      await self.scheduleAgentTasks(task.workspaceId, task.agentId);
      return;
    }
  }
  if (!self.wakeUpCallback) {
    console.warn(`[TodoAutoplayService] wakeUpCallback not set — reply saved in ${channelId} but agent not notified`);
    return;
  }
  self.wakeUpCallback(channelId, channel.agentId as string, notice?.prompt ?? text, 'user_message').catch((err) => {
    console.error(`[TodoAutoplayService] reply wakeUpCallback error for channel ${channelId}:`, err);
  });
  console.log(
    `[TodoAutoplayService] Reply saved${task ? ` for task ${task.nodeId}` : ''}; woke agent ${channel.agentId} at once (no playing runner)`,
  );
}

