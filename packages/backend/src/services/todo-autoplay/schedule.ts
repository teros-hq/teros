/**
 * Autoplay schedule. Methods of TodoAutoplayService, moved unchanged.
 * `self` is the service. Behaviour is the same.
 */

import type { Document } from 'mongodb';
import {
  TASK_KINDS_FILTER,
  startableTasks,
  writeNode,
  type TodoNode,
} from '../../mca-actions/todo';
import { SYSTEM_ACTOR } from '../../mca-actions/todo-log';
import { actorFromLogActor, emitTaskStateChanged } from '../todo-event-emitters';
import { getMcaActionDeps } from '../../mca-actions';
import { COLLECTIONS, collection } from '../../db';
import { getChannelWorkerRegistry } from '../channel-worker-host';
import {
  UNPLANNED,
  agentTasks,
  byQueueHead,
  byQueueOrder,
  byTreeOrder,
  plannedUpTo,
  reviewedBy,
  todoToday,
  unassignedTasks,
} from './policy';
import { buildTodoRewakeMessage } from './messages';
import type { TodoAutoplayService } from '../todo-autoplay-service';

/**
 * Run the scheduling cycle for every enabled runner with slots of the
 * workspace (the global play's "start working"): a disabled runner
 * (playEnabled false) is excluded — the point of the two-level model.
 * @spec TODOAP-REQ-30
 */
export async function scheduleAllEnabled(self: TodoAutoplayService, workspaceId: string): Promise<void> {
  try {
    const enabled = await self.runners()
      .find({ workspaceId, playEnabled: true, slots: { $gt: 0 } })
      .sort({ createdAt: 1 })
      .toArray();
    for (const rel of enabled) await self.scheduleAgentTasks(workspaceId, rel.agentId);
  } catch (err) {
    console.error(`[TodoAutoplayService] scheduleAllEnabled error in workspace ${workspaceId}:`, err);
  }
}


/**
 * The workspace's global STOP (TODOAP-REQ-31): pause the autoplay AND abort
 * every in-flight turn of the workspace's todo tasks — the equivalent of
 * going to each task's conversation and pressing stop. Soft abort: the
 * worker's current item is rejected, the turn's finally clears the task's
 * `running` flag, and the task stays `working` with no live turn — a
 * coherent state nothing restarts until the global play. Channels with no
 * active worker are skipped (nothing to abort). Returns how many turns were
 * aborted.
 * @spec TODOAP-REQ-31
 */
export async function stopGlobal(self: TodoAutoplayService, workspaceId: string): Promise<number> {
  await self.setGlobalPlay(workspaceId, false);
  const running = await self.nodes()
    .find(
      { workspaceId, kind: TASK_KINDS_FILTER, running: true, channelId: { $type: 'string', $ne: '' } },
      { projection: { _id: 0, channelId: 1 } },
    )
    .toArray();
  let aborted = 0;
  for (const node of running) {
    const worker = getChannelWorkerRegistry().get(node.channelId!);
    if (!worker) continue; // no live turn — nothing to abort
    try {
      await worker.abort({ kind: 'soft' });
      aborted++;
    } catch (err) {
      console.error(`[TodoAutoplayService] stopGlobal abort failed for channel ${node.channelId}:`, err);
    }
  }
  return aborted;
}


/**
 * An unassigned task became eligible: run the cycle for every playing
 * runner of the workspace that picks up unassigned tasks. Fire and forget.
 * @spec TODOAP-REQ-22
 */
export async function scheduleUnassignedPickers(self: TodoAutoplayService, workspaceId: string): Promise<void> {
  try {
    // Global play/pause (TODOAP-REQ-30): paused stops the pickup too.
    if (!(await self.getGlobalPlay(workspaceId))) return;
    const pickers = await self.runners()
      .find({ workspaceId, playEnabled: true, slots: { $gt: 0 }, pickUnassigned: true })
      .sort({ createdAt: 1 })
      .toArray();
    for (const rel of pickers) await self.scheduleAgentTasks(workspaceId, rel.agentId);
  } catch (err) {
    console.error(`[TodoAutoplayService] scheduleUnassignedPickers error in workspace ${workspaceId}:`, err);
  }
}


/**
 * Main scheduling function. Called whenever a slot may have freed up or a
 * new eligible task appeared. Safe to call fire-and-forget; errors are
 * logged, never propagated.
 */
/** @spec TODOAP-REQ-18 */
export async function scheduleAgentTasks(self: TodoAutoplayService, workspaceId: string, agentId: string): Promise<void> {
  const cycle = self._enterCycle(workspaceId, agentId);
  try {
    if (cycle.ahead) await cycle.ahead;
    await self._scheduleAgentTasksInternal(workspaceId, agentId, cycle, cycle.others());
  } catch (err) {
    console.error(
      `[TodoAutoplayService] scheduleAgentTasks error for agent ${agentId} in workspace ${workspaceId}:`,
      err,
    );
  } finally {
    cycle.leave();
  }
}


/** @spec TODOAP-REQ-18 */
export function _enterCycle(self: TodoAutoplayService, workspaceId: string, agentId: string) {
  const key = `${workspaceId}\u0000${agentId}`;
  const ahead = self.cycleTurns.get(key);
  let open = () => {};
  const turn = new Promise<void>((resolve) => {
    open = resolve;
  });
  const chain = ahead ? ahead.then(() => turn) : turn;
  self.cycleTurns.set(key, chain);
  const mine = { ids: [] as string[], anon: 0 };
  const release = () => {
    open();
    if (self.cycleTurns.get(key) === chain) self.cycleTurns.delete(key);
  };
  return {
    ahead,
    others: () => {
      const ids = new Set<string>();
      let anon = 0;
      for (const p of self.cyclePicks.get(key) ?? []) {
        for (const id of p.ids) ids.add(id);
        anon += p.anon;
      }
      return { ids, anon };
    },
    decided: (ids: string[], anon: number) => {
      mine.ids = ids;
      mine.anon = anon;
      self.cyclePicks.set(key, (self.cyclePicks.get(key) ?? new Set()).add(mine));
      release();
    },
    leave: () => {
      release();
      const picks = self.cyclePicks.get(key);
      picks?.delete(mine);
      if (picks?.size === 0) self.cyclePicks.delete(key);
    },
  };
}


/** @spec TODOAP-REQ-18 */
export async function _countActiveWith(self: TodoAutoplayService, 
    workspaceId: string,
    agentId: string,
    others: { ids: Set<string>; anon: number },
  ): Promise<number> {
  if (others.ids.size === 0) return (await self.countActive(workspaceId, agentId)) + others.anon;
  const busy = new Set(others.ids);
  const found = await self.nodes()
    .find({ ...agentTasks(workspaceId, agentId), $or: [{ running: true }, { state: 'working' }] })
    .project<{ nodeId: string; running?: boolean }>({ _id: 0, nodeId: 1, running: 1 })
    .toArray();
  for (const n of found) {
    if (n.running === true || self.agentRunners?.holds(workspaceId, n.nodeId)) busy.add(n.nodeId);
  }
  for (const nodeId of await self._reviewingNodeIds(workspaceId, agentId)) busy.add(nodeId);
  return busy.size + others.anon;
}


/** @spec APO-REQ-6 */
export async function _reviewingNodeIds(self: TodoAutoplayService, workspaceId: string, agentId: string): Promise<string[]> {
  const reviewed = await self.nodes()
    .find({ ...reviewedBy(workspaceId, agentId), reviewChannelId: { $type: 'string' } })
    .project<{ nodeId: string; reviewChannelId: string }>({ _id: 0, nodeId: 1, reviewChannelId: 1 })
    .toArray();
  if (reviewed.length === 0) return [];
  const running = await collection(self.db, COLLECTIONS.channels)
    .find({ channelId: { $in: reviewed.map((n) => n.reviewChannelId) }, agentId, running: true })
    .project<{ channelId: string }>({ _id: 0, channelId: 1 })
    .toArray();
  const live = new Set(running.map((c) => c.channelId));
  return reviewed.filter((n) => live.has(n.reviewChannelId)).map((n) => n.nodeId);
}


/** @spec TODOAP-REQ-18 */
export async function _scheduleAgentTasksInternal(self: TodoAutoplayService, 
    workspaceId: string,
    agentId: string,
    cycle: ReturnType<TodoAutoplayService['_enterCycle']>,
    others: { ids: Set<string>; anon: number },
  ): Promise<void> {
  // 0. Global play/pause (TODOAP-REQ-30): paused stops every runner.
  if (!(await self.getGlobalPlay(workspaceId))) return;

  // 1. Runner
  const rel = await self.getRunner(workspaceId, agentId);
  if (!rel || !rel.playEnabled || rel.slots <= 0) return;

  // 2–3. Available slots
  const activeSlots = await self._countActiveWith(workspaceId, agentId, others);
  const availableSlots = rel.slots - activeSlots;

  // 4. Stuck tasks (re-wake): working, with a conversation, no turn running.
  // Archived tasks are left out of every group of candidates (TODOAP-REQ-37).
  const stuck = await self.nodes()
    .find({ ...agentTasks(workspaceId, agentId), state: 'working', channelId: { $type: 'string' }, running: false })
    .toArray()
    .then((found) => self._withoutArchived(workspaceId, found))
    .then((found) => found.filter((n) => !others.ids.has(n.nodeId)));
  stuck.sort(byQueueOrder); // TODOAP-REQ-25: never the database's natural order

  // 5. Orphaned working tasks (start, TODOAP-REQ-27): working, assigned to the
  // runner, with NO conversation (worked by hand in a chat, or sent back from
  // review / unblocked without one). Whatever their planned day — finish what
  // was started before picking anything new, like the stuck ones.
  const orphaned = await self.nodes()
    .find({
      ...agentTasks(workspaceId, agentId),
      state: 'working',
      channelId: { $not: { $type: 'string' } },
      running: { $ne: true },
    })
    .toArray()
    .then((found) => self._withoutArchived(workspaceId, found))
    .then((found) =>
      found.filter((n) => !self.agentRunners?.holds(workspaceId, n.nodeId) && !others.ids.has(n.nodeId)),
    );
  orphaned.sort(byQueueOrder);

  // One-working-per-runner (TODOAP-REQ-28) — the pickup-time demotion. A
  // pickup only happens when a slot is free; with every slot held by a live
  // turn there is no pickup, and the working candidates are next in line to
  // be resumed (a task whose turn just ended, a fresh reply or send-back —
  // TODOAP-REQ-24 leaves those stuck for the next cycle, and demoting them would
  // strip the operator's reply of its stuck-first priority). So:
  //   - availableSlots <= 0 → no pickup, nothing demoted, the candidates
  //     stay `working` as "about to be resumed";
  //   - availableSlots > 0 → the first candidates (stuck, then orphaned, in
  //     queue order) get the slots; the working candidates BEYOND the free
  //     slots are demoted to `pending` — `working` must never lie about who
  //     is on it. The demotion keeps the day, position, conversation,
  //     input/output and log (an unplanned task is planned for today, or it
  //     would be invisible to the pickup); the task is re-picked by the
  //     normal flow. A task whose turn is running was never a candidate (it
  //     holds a slot), so a live conversation is never demoted.
  if (availableSlots <= 0) return;
  const leftoverWorking = [...stuck, ...orphaned].slice(availableSlots);
  for (const node of leftoverWorking) {
    await self._demoteToPending(workspaceId, node);
  }

  // 6. Eligible tasks: pending, planned for today or earlier, and — TODODEP
  // — with every dependency resolved (a blocker not done/cancelled keeps
  // the task waiting; the reason is logged, never a silent skip).
  // With `pickUnplanned` (TODOAP-REQ-33) the pending tasks with no planned
  // day are eligible too, after every planned one, in tree order.
  // A task a person moved to working by hand (APO-REQ-2, `queueHeadAt`) is
  // eligible whatever its planned day and goes first, the most recent first.
  const today = todoToday();
  const own = { ...agentTasks(workspaceId, agentId), state: 'pending' as const };
  const notPicked = <N extends { nodeId: string }>(found: N[]) => found.filter((n) => !others.ids.has(n.nodeId));
  const headRaw = notPicked(await self.nodes().find({ ...own, queueHeadAt: { $exists: true } } as Document).toArray());
  const atHead = new Set(headRaw.map((n) => n.nodeId));
  const notHead = { ...own, queueHeadAt: { $exists: false } };
  const eligibleRaw = notPicked(await self.nodes().find({ ...notHead, ...plannedUpTo(today) }).toArray());
  const unplannedRaw = rel.pickUnplanned ? notPicked(await self.nodes().find({ ...notHead, ...UNPLANNED }).toArray()) : [];
  const ownRaw = await self._withoutArchived(workspaceId, [...headRaw, ...eligibleRaw, ...unplannedRaw]);
  const { startable, waiting } = await startableTasks(self.db, workspaceId, ownRaw);
  for (const w of waiting) {
    console.log(
      `[TodoAutoplayService] Task ${w.node.nodeId} ("${w.node.text}") not started — ${w.reason}`,
    );
  }
  const rest = startable.filter((n) => !atHead.has(n.nodeId));
  const eligible = [
    ...startable.filter((n) => atHead.has(n.nodeId)).sort(byQueueHead),
    ...rest.filter((n) => !!n.plannedFor).sort(byQueueOrder),
    ...rest.filter((n) => !n.plannedFor).sort(byTreeOrder),
  ];

  // Review rounds (APO-REQ-6): tasks in review whose reviewer is this agent
  // and whose current round has not reached its review conversation yet.
  const reviews = notPicked(
    await self._withoutArchived(
      workspaceId,
      await self.nodes()
        .find({ ...reviewedBy(workspaceId, agentId), state: 'review', reviewPending: true })
        .toArray(),
    ),
  );
  reviews.sort(byQueueOrder);

  // Stuck tasks first (re-wake), then orphaned working ones (start), then
  // review rounds (others' finished work waits on them), then eligible
  // tasks (start new).
  const toProcess: Array<{ node: TodoNode; kind: 'rewake' | 'start' | 'review' }> = [
    ...stuck.map((node) => ({ node, kind: 'rewake' as const })),
    ...orphaned.map((node) => ({ node, kind: 'start' as const })),
    ...reviews.map((node) => ({ node, kind: 'review' as const })),
    ...eligible.map((node) => ({ node, kind: 'start' as const })),
  ].slice(0, availableSlots);
  cycle.decided(
    toProcess.map(({ node }) => node.nodeId),
    rel.pickUnassigned === true ? availableSlots - toProcess.length : 0,
  );

  for (const { node, kind } of toProcess) {
    if (kind === 'rewake') await self._rewakeTask(workspaceId, node, agentId);
    else if (kind === 'review') await self._reviewForRunner(workspaceId, node, agentId);
    else await self._startForRunner(workspaceId, node);
  }

  // 7. Unassigned tasks under the scope (TODOAP-REQ-22), after the own ones.
  const left = availableSlots - toProcess.length;
  if (left > 0 && rel.pickUnassigned === true) {
    const unassigned = await self._unassignedEligible(workspaceId, rel.scopeNodeId ?? null, today, rel.pickUnplanned);
    let started = 0;
    for (const node of unassigned) {
      if (started >= left) break;
      if (await self._startForRunner(workspaceId, node, agentId)) started++;
    }
  }
}


/**
 * The unassigned eligible tasks under a scope group (any depth; the whole
 * tree when null), in queue order. Empty when the scope group no longer
 * exists (the pickup is suspended). One query for the candidates, plus
 * the scope check and one read of the workspace's tree when scoped. With
 * `pickUnplanned`, the tasks with no planned day follow the planned ones,
 * in tree order.
 * @spec TODOAP-REQ-22
 * @spec TODOAP-REQ-33
 * @spec TODOAP-REQ-37
 */
export async function _unassignedEligible(self: TodoAutoplayService, 
    workspaceId: string,
    scopeNodeId: string | null,
    today: string,
    pickUnplanned: boolean,
  ): Promise<TodoNode[]> {
  if (scopeNodeId !== null && !(await self.scopeGroup(workspaceId, scopeNodeId))) return [];
  const free = { ...unassignedTasks(workspaceId), state: 'pending' as const };
  const candidatesRaw = await self.nodes().find({ ...free, ...plannedUpTo(today) }).toArray();
  if (pickUnplanned) candidatesRaw.push(...(await self.nodes().find({ ...free, ...UNPLANNED }).toArray()));
  // TODODEP gate: unresolved dependencies keep the task waiting (reason logged).
  const gated = await startableTasks(self.db, workspaceId, await self._withoutArchived(workspaceId, candidatesRaw));
  for (const w of gated.waiting) {
    console.log(
      `[TodoAutoplayService] Unassigned task ${w.node.nodeId} ("${w.node.text}") not picked up — ${w.reason}`,
    );
  }
  let candidates = gated.startable;
  if (scopeNodeId !== null && candidates.length > 0) {
    const tree = await self.nodes()
      .find({ workspaceId }, { projection: { _id: 0, nodeId: 1, parentId: 1 } })
      .toArray();
    const children = new Map<string, string[]>();
    for (const n of tree) {
      if (!n.parentId) continue;
      const list = children.get(n.parentId) ?? [];
      list.push(n.nodeId);
      children.set(n.parentId, list);
    }
    const inside = new Set<string>();
    const stack = [...(children.get(scopeNodeId) ?? [])];
    while (stack.length > 0) {
      const id = stack.pop() as string;
      if (inside.has(id)) continue;
      inside.add(id);
      stack.push(...(children.get(id) ?? []));
    }
    candidates = candidates.filter((n) => inside.has(n.nodeId));
  }
  return [
    ...candidates.filter((n) => !!n.plannedFor).sort(byQueueOrder),
    ...candidates.filter((n) => !n.plannedFor).sort(byTreeOrder),
  ];
}


/** @spec TODOAP-REQ-7 */
export async function _rewakeTask(self: TodoAutoplayService, workspaceId: string, node: TodoNode, agentId: string): Promise<void> {
  if (!self.wakeUpCallback) {
    console.warn('[TodoAutoplayService] Re-wake skipped: wakeUpCallback not set');
    return;
  }
  try {
    // A live turn despite the node's flag: the message would interrupt the
    // agent, and at the cap block a task somebody is working on.
    const live = await collection(self.db, COLLECTIONS.channels).findOne(
      { channelId: node.channelId, workspaceId, running: true },
      { projection: { _id: 1 } },
    );
    if (live) return;

    const count = node.autoWakeCount ?? 0;
    if (count >= self.autoWakeCap) {
      await self._blockStuckTask(workspaceId, node);
      return;
    }
    // Count this re-wake BEFORE dispatching, so a crash mid-turn still
    // advances the counter (fail toward blocking a stuck task, not looping).
    const updated = await self.nodes().findOneAndUpdate(
      { workspaceId, nodeId: node.nodeId },
      { $inc: { autoWakeCount: 1 }, $set: { updatedAt: Date.now() } },
      { returnDocument: 'after' },
    );
    if (!updated) return;
    await self.broadcastNodeChanged(workspaceId, updated, 'autoplay-rewake');

    const channelId = node.channelId as string;
    self.wakeUpCallback(channelId, agentId, buildTodoRewakeMessage(node), 'autorun').catch((err) => {
      console.error('[TodoAutoplayService] Re-wake wakeUpCallback error:', err);
    });
    console.log(
      `[TodoAutoplayService] Re-woke task ${node.nodeId} via channel ${channelId} (wake ${count + 1}/${self.autoWakeCap})`,
    );
  } catch (err) {
    console.error(`[TodoAutoplayService] Re-wake error for task ${node.nodeId}:`, err);
  }
}


/** Start the periodic scheduler. Safe to call multiple times; only starts once. */
/** @spec TODOAP-REQ-18 */
export function startPeriodicScheduler(self: TodoAutoplayService): void {
  if (self.schedulerInterval) return;
  self.schedulerInterval = setInterval(async () => {
    try {
      await self._runPeriodicSchedule();
    } catch (err) {
      console.error('[TodoAutoplayService] Periodic scheduler error:', err);
    }
  }, 60_000);
  console.log('[TodoAutoplayService] Periodic scheduler started (60s interval)');
}


/** @spec TODOAP-REQ-18 */
export function stopPeriodicScheduler(self: TodoAutoplayService): void {
  if (self.schedulerInterval) {
    clearInterval(self.schedulerInterval);
    self.schedulerInterval = null;
    console.log('[TodoAutoplayService] Periodic scheduler stopped');
  }
}


/** The periodic cycle body, for tests (the interval calls the same method). */
/** @spec TODOAP-REQ-18 */
export async function _runPeriodicScheduleForTest(self: TodoAutoplayService): Promise<void> {
  await self._runPeriodicSchedule();
}


/** @spec TODOAP-REQ-18 */
export async function _runPeriodicSchedule(self: TodoAutoplayService): Promise<void> {
  // Zombie running flags first: they hold slots no turn is using.
  await self._cleanupZombieTasks();
  // Same for review turns (TODOAP-REQ-39).
  await self._cleanupZombieReviews();

  // Idle working sweep (TODOAP-REQ-38) — BEFORE the active-runner check and
  // the global play/pause, and regardless of both: a task nobody is on is
  // `pending` whether or not its runner is playing, so gating the sweep on
  // active runners would skip the very cases it exists for.
  await self._sweepIdleWorkingTasks();

  const active = await self.runners().find({ playEnabled: true, slots: { $gt: 0 } }).toArray();
  if (active.length === 0) return;

  // Global play/pause (TODOAP-REQ-30): skip the workspaces that are paused.
  // One read per workspace with active runners — the paused ones stop here.
  const playing: Record<string, boolean> = {};
  for (const rel of active) {
    if (playing[rel.workspaceId] === undefined) {
      playing[rel.workspaceId] = await self.getGlobalPlay(rel.workspaceId);
    }
    if (!playing[rel.workspaceId]) continue;
    await self.scheduleAgentTasks(rel.workspaceId, rel.agentId);
  }
}


/**
 * Demote to `pending` every AGENT task in `working` with no live turn whose
 * node was last updated more than `idleTimeoutMs` ago (default 5 min):
 * `working` means someone is on the task right now, so a task whose turn
 * ended and was not resumed — autoplay paused, no free slot, agent gone —
 * goes back to the queue with its progress instead of lying about who is
 * on it.
 *
 * Scope, deliberately narrow:
 *   - AGENT tasks only — a human's `working` means "they took it and we all
 *     know"; they manage it by hand (Pablo, 2026-10-30).
 *   - No live turn: `running` is not true AND the linked conversation (when
 *     one exists) is not running either — the zombie clean-up has already
 *     reset stale `running` flags by the time this runs, so a task still
 *     marked running with a live channel is a real live turn and is left
 *     alone. A task the Claude Code runner holds (a session it follows
 *     between turns) is someone on it too.
 *   - Not archived (TODOAP-REQ-37): an archived task keeps its state and
 *     its planned day.
 *   - `updatedAt` older than the timeout: any write to the node (progress,
 *     log, output, state) refreshes it, so activity anywhere on the task
 *     keeps it `working`.
 * The write is the same as the pickup-time demotion (`_demoteToPending`),
 * with the idle reason in the log, so the task keeps its day, position,
 * conversation, input/output and log and is re-picked by the normal flow.
 * @spec TODOAP-REQ-38
 * @spec TODOAP-REQ-37
 */
export async function _sweepIdleWorkingTasks(self: TodoAutoplayService): Promise<void> {
  try {
    const cutoff = Date.now() - self.idleTimeoutMs;
    const idle = await self.nodes()
      .find({
        kind: TASK_KINDS_FILTER,
        state: 'working',
        'assignee.kind': 'agent',
        running: { $ne: true },
        updatedAt: { $lt: cutoff },
      })
      .project<Pick<TodoNode, 'nodeId' | 'workspaceId' | 'channelId' | 'plannedFor' | 'parentId' | 'archived'>>({
        _id: 0,
        nodeId: 1,
        workspaceId: 1,
        channelId: 1,
        plannedFor: 1,
        parentId: 1,
        archived: 1,
      })
      .toArray();
    if (idle.length === 0) return;

    // Archived tasks stay as they are (TODOAP-REQ-37) — checked per
    // workspace, the ancestors of one workspace's tasks at a time.
    const byWorkspace = new Map<string, typeof idle>();
    for (const node of idle) {
      byWorkspace.set(node.workspaceId, [...(byWorkspace.get(node.workspaceId) ?? []), node]);
    }
    const candidates: typeof idle = [];
    for (const [workspaceId, tasks] of byWorkspace) {
      candidates.push(...(await self._withoutArchived(workspaceId, tasks)));
    }
    if (candidates.length === 0) return;

    // A candidate whose linked conversation is still running has a live
    // turn despite the stale node flag — leave it alone.
    const withChannel = candidates.filter((c) => typeof c.channelId === 'string');
    let liveChannels = new Set<string>();
    if (withChannel.length > 0) {
      const running = await collection(self.db, COLLECTIONS.channels)
        .find({ channelId: { $in: withChannel.map((c) => c.channelId) }, running: true })
        .project<{ channelId: string }>({ channelId: 1 })
        .toArray();
      liveChannels = new Set(running.map((c) => c.channelId));
    }

    for (const node of candidates) {
      if (typeof node.channelId === 'string' && liveChannels.has(node.channelId)) continue;
      if (self.agentRunners?.holds(node.workspaceId, node.nodeId)) continue;
      const guard: Document = {
        state: 'working',
        running: { $ne: true },
        ...(typeof node.channelId === 'string'
          ? { channelId: node.channelId }
          : { channelId: { $not: { $type: 'string' } } }),
      };
      const updated = await writeNode(self.db, node.workspaceId, node.nodeId, {
        $set: {
          state: 'pending',
          completed: false,
          blockedReason: null,
          ...(node.plannedFor ? {} : { plannedFor: todoToday() }),
        },
        guard,
        log: { text: 'Autoplay: back to pending — working without activity for too long', actor: SYSTEM_ACTOR },
      });
      if (!updated) continue; // raced with a concurrent change
      console.log(
        `[TodoAutoplayService] Swept idle working task ${node.nodeId} to pending (no activity since ${new Date(cutoff).toISOString()})`,
      );
      await self.broadcastNodeChanged(node.workspaceId, updated, 'set-state');
      const svc = getMcaActionDeps().todoSubscriptions;
      if (svc) {
        try {
          emitTaskStateChanged(svc, node.workspaceId, updated, 'working', 'pending', actorFromLogActor(SYSTEM_ACTOR), {
            reason: 'autoplay: working without activity for too long',
          });
        } catch (err) {
          console.error(`[TodoAutoplayService] task_state_changed emission failed for ${node.nodeId}:`, err);
        }
      }
    }
  } catch (err) {
    console.error('[TodoAutoplayService] Idle working sweep error:', err);
  }
}


/**
 * Reset `running` on tasks whose linked conversation is not running (the
 * turn's finally never ran: crash, restart mid-turn), with the log entry
 * "Autoplay: running flag reset", and broadcast each one.
 * @spec TODOAP-REQ-8
 */
export async function _cleanupZombieTasks(self: TodoAutoplayService): Promise<void> {
  try {
    // Claude Code tasks have no conversation: their flag is a zombie when no
    // watch of this process follows the session (restart mid-turn).
    const ccr = await self.nodes()
      .find({ running: true, channelId: { $not: { $type: 'string' } } })
      .project<Pick<TodoNode, 'nodeId' | 'workspaceId'>>({ _id: 0, nodeId: 1, workspaceId: 1 })
      .toArray();
    for (const z of ccr) {
      if (!self.agentRunners || self.agentRunners.hasWatch(z.nodeId)) continue;
      const updated = await writeNode(self.db, z.workspaceId, z.nodeId, {
        $set: { running: false },
        guard: { running: true },
        log: { text: 'Autoplay: running flag reset', actor: SYSTEM_ACTOR },
      });
      if (updated) await self.broadcastNodeChanged(z.workspaceId, updated, 'set-running');
    }

    const candidates = await self.nodes()
      .find({ running: true, channelId: { $type: 'string' } })
      .project<Pick<TodoNode, 'nodeId' | 'workspaceId' | 'channelId'>>({
        _id: 0,
        nodeId: 1,
        workspaceId: 1,
        channelId: 1,
      })
      .toArray();
    if (candidates.length === 0) return;

    const runningChannels = await collection(self.db, COLLECTIONS.channels)
      .find({ channelId: { $in: candidates.map((c) => c.channelId) }, running: true })
      .project<{ channelId: string }>({ channelId: 1 })
      .toArray();
    const runningSet = new Set(runningChannels.map((c) => c.channelId));

    for (const zombie of candidates.filter((c) => !runningSet.has(c.channelId as string))) {
      const updated = await writeNode(self.db, zombie.workspaceId, zombie.nodeId, {
        $set: { running: false },
        guard: { running: true },
        log: { text: 'Autoplay: running flag reset', actor: SYSTEM_ACTOR },
      });
      if (!updated) continue;
      console.log(
        `[TodoAutoplayService] Reset zombie task ${zombie.nodeId} — channel ${zombie.channelId} is not running`,
      );
      await self.broadcastNodeChanged(zombie.workspaceId, updated, 'set-running');
    }
  } catch (err) {
    console.error('[TodoAutoplayService] Zombie task cleanup error:', err);
  }
}

