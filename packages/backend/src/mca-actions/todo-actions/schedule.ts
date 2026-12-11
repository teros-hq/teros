/**
 * Todo-list schedule actions. The handlers are unchanged.
 */

import type { Db } from 'mongodb';
import type { McaActionCtx } from '../index';
import type { TodoActionRegistry } from './registry';
import { actorFromLogActor, emitTaskPlanned } from '../../services/todo-event-emitters';
import { resolveActor } from '../todo-log';
import {
  DayTask,
  GetDaySchema,
  PlanNodeSchema,
  archiveHiddenIds,
  assigneeOf,
  autoplayOf,
  dependencyFieldsOf,
  dependencyStatusMap,
  dependentsMapOf,
  effectiveProgressMap,
  emitFor,
  ensureTodoIndexes,
  isContainer,
  kindOf,
  loadWorkspaceNodes,
  nodeNotFound,
  nodeSummary,
  nodes,
  notATask,
  planOf,
  projectMapOf,
  renumberDay,
  reportedProgressOf,
  requireTenant,
  reviewerOf,
  scheduleFor,
  scheduleUnassigned,
  stateOf,
  tagsOf,
  utcToday,
  validateInput,
  writeNode,
  writeStateTransition,
  type NodeState,
  type TodoNode,
} from '../todo';

/**
 * Plan a task for a day, move it within or between days, set its time, or
 * take it off its day (`day: null`, which also clears the time).
 *   - `index` places it in the day's plan (clamped; omitted = end of the
 *     day, or its current slot when the day does not change); the target
 *     day is renumbered 0..N-1, and so is the day it left.
 *   - `time` 'HH:MM' sets the planned time, null clears it, omitted keeps it.
 *   - Logs "Planned for <day>[ at <time>]", "Planned time …" or "Removed
 *     from the day"; a pure reorder within the day logs nothing.
 * Groups are never planned (NOT_A_TASK).
 * Scope: findOne, find({ workspaceId, plannedFor }), findOneAndUpdate and
 * bulkWrite({ workspaceId, nodeId }).
 * @spec UTT-REQ-1
 */
export async function planNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(PlanNodeSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'planned day', kindOf(node));
  const from = node.plannedFor ?? null;
  const to = input.day;

  if (to === null) {
    if (from === null) return { node: nodeSummary(node), day: null, previousDay: null };
    const unplanActor = await resolveActor(db, wsId, ctx, body);
    const updated = await writeNode(db, wsId, input.nodeId, {
      $set: { plannedFor: null, dayOrder: null, plannedTime: null },
      log: { text: 'Removed from the day', actor: unplanActor },
    });
    if (!updated) return nodeNotFound(input.nodeId);
    await renumberDay(db, wsId, from);
    // todo.task_planned (todo/events spec — day cleared).
    emitFor(wsId, updated, (svc, ws) =>
      emitTaskPlanned(svc, ws, updated, null, null, actorFromLogActor(unplanActor)),
    );
    return { node: nodeSummary(updated), day: null, previousDay: from };
  }

  const others = await nodes(db)
    .find({ workspaceId: wsId, plannedFor: to, nodeId: { $ne: input.nodeId } })
    .sort({ dayOrder: 1, position: 1 })
    .project<{ nodeId: string }>({ nodeId: 1 })
    .toArray();
  const wanted =
    input.index !== undefined
      ? input.index
      : from === to && typeof node.dayOrder === 'number'
        ? node.dayOrder
        : others.length;
  const index = Math.min(Math.max(0, wanted), others.length);
  const previousTime = node.plannedTime ?? null;
  const time = input.time === undefined ? previousTime : input.time;

  let log: string | undefined;
  if (from !== to) log = `Planned for ${to}${time ? ` at ${time}` : ''}`;
  else if (time !== previousTime) log = time ? `Planned time ${time}` : 'Planned time cleared';

  const planActor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { plannedFor: to, dayOrder: index, plannedTime: time },
    log: log ? { text: log, actor: planActor } : undefined,
  });
  if (!updated) return nodeNotFound(input.nodeId);

  const ordered = others.map((o) => o.nodeId);
  ordered.splice(index, 0, input.nodeId);
  const ops = ordered
    .map((nodeId, i) => ({ nodeId, i }))
    .filter((o) => o.nodeId !== input.nodeId)
    .map((o) => ({
      updateOne: { filter: { workspaceId: wsId, nodeId: o.nodeId }, update: { $set: { dayOrder: o.i } } },
    }));
  if (ops.length > 0) await nodes(db).bulkWrite(ops);
  if (from !== null && from !== to) await renumberDay(db, wsId, from);
  // todo.task_planned (todo/events spec — day set/changed/time set).
  // A pure reorder within the same day (no log) emits nothing, matching
  // the log discipline.
  if (log) {
    emitFor(wsId, updated, (svc, ws) =>
      emitTaskPlanned(svc, ws, updated, to, time, actorFromLogActor(planActor)),
    );
  }
  // Scheduling trigger (TODOAP-REQ-18): a task planned for today or earlier
  // may now be eligible for its agent, or for a runner picking up
  // unassigned tasks (TODOAP-REQ-22).
  scheduleFor(wsId, updated);
  scheduleUnassigned(wsId, updated);
  return { node: nodeSummary(updated), day: to, previousDay: from };
}


/**
 * The "Por día" view of one day:
 *   - `tasks`: the tasks planned for `day`, in plan order (dayOrder);
 *   - `overdue`: open tasks planned before `today` (oldest first);
 *   - `unplanned`: open tasks with no day, in tree order.
 * `today` is the caller's calendar day (defaults to the UTC date). Each
 * entry carries state, effective progress, plan fields and `path` (the
 * ancestors' titles, root first). Archived nodes are hidden (an archived
 * task leaves every day list; its subtree is hidden with it).
 * Scope: the capped whole-workspace scan { workspaceId }.
 * @spec UTT-REQ-1
 */
export async function getDay(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(GetDaySchema, body);
  const today = input.today ?? utcToday();
  const all = await loadWorkspaceNodes(db, wsId, {
    sort: { position: 1 },
    projection: {
      _id: 0,
      nodeId: 1,
      parentId: 1,
      text: 1,
      completed: 1,
      position: 1,
      kind: 1,
      state: 1,
      blockedReason: 1,
      blockedFrom: 1,
      progress: 1,
      'output.format': 1,
      plannedFor: 1,
      dayOrder: 1,
      plannedTime: 1,
      assignee: 1,
      reviewer: 1,
      channelId: 1,
      reviewChannelId: 1,
      runner: 1,
      running: 1,
      reviewRunning: 1,
      autoWakeCount: 1,
      startFailCount: 1,
      expectedOutput: 1,
      outputUpdatedAt: 1,
      dependencies: 1,
      archived: 1,
      archivedAt: 1,
      completedAt: 1,
      tags: 1,
      updatedAt: 1,
    },
  });
  // UTT-REQ-4: the project of every node.
  const projects = projectMapOf(all);
  // Archive: a node is hidden when it or any ancestor is archived — the
  // tree walk below skips hidden nodes, so an archived task leaves every
  // day list (tasks/overdue/unplanned) together with its subtree.
  const hidden = archiveHiddenIds(all);
  const progress = effectiveProgressMap(all);
  const byId = new Map(all.map((n) => [n.nodeId, n]));
  // TODODEP: semáforo + inverse edges for the day's rows.
  const depStatus = dependencyStatusMap(all);
  const dependents = dependentsMapOf(all);
  const childrenMap = new Map<string | null, TodoNode[]>();
  for (const n of all) {
    const key = n.parentId ?? null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(n);
  }

  function pathOf(n: TodoNode): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    let p = n.parentId ? byId.get(n.parentId) : undefined;
    while (p && !seen.has(p.nodeId)) {
      seen.add(p.nodeId);
      out.unshift(p.text);
      p = p.parentId ? byId.get(p.parentId) : undefined;
    }
    return out;
  }

  function toDayTask(n: TodoNode): DayTask {
    return {
      nodeId: n.nodeId,
      parentId: n.parentId,
      text: n.text,
      state: stateOf(n) as NodeState,
      blockedReason: n.blockedReason ?? null,
      blockedFrom: n.blockedFrom,
      progress: progress.get(n.nodeId) ?? null,
      reportedProgress: reportedProgressOf(n),
      ...planOf(n),
      hasOutput: Boolean(n.output),
      assignee: assigneeOf(n),
      reviewer: reviewerOf(n),
      ...autoplayOf(n),
      ...dependencyFieldsOf(n, byId, depStatus, dependents),
      project: projects.get(n.nodeId) ?? null,
      tags: tagsOf(n),
      path: pathOf(n),
    };
  }

  // Tree order (depth first by position) for stable listings.
  const ordered: TodoNode[] = [];
  const visit = (parentId: string | null, guard: Set<string>) => {
    for (const kid of childrenMap.get(parentId) ?? []) {
      if (guard.has(kid.nodeId)) continue;
      if (hidden.has(kid.nodeId)) continue; // Archive: hidden subtree
      guard.add(kid.nodeId);
      ordered.push(kid);
      visit(kid.nodeId, guard);
    }
  };
  visit(null, new Set());
  const treeIndex = new Map(ordered.map((n, i) => [n.nodeId, i]));
  const tasks = ordered.filter((n) => kindOf(n) === 'task');
  // Open for the day plan: neither done nor cancelled (a cancelled task
  // left the plan when it was cancelled; legacy rows with a stale
  // plannedFor are filtered here too). Pablo, 2026-10-30.
  const isOpen = (n: TodoNode) => {
    const s = stateOf(n);
    return s !== 'done' && s !== 'cancelled';
  };
  const byPlan = (a: TodoNode, b: TodoNode) =>
    (a.dayOrder ?? 0) - (b.dayOrder ?? 0) || (treeIndex.get(a.nodeId)! - treeIndex.get(b.nodeId)!);

  return {
    day: input.day,
    today,
    // The day's own list keeps done rows (they were planned and finished);
    // cancelled rows are excluded — cancelling removes the task from the
    // plan (writeStateTransition clears plannedFor), and a legacy row
    // with a stale plannedFor is dropped here too.
    tasks: tasks
      .filter((n) => n.plannedFor === input.day && stateOf(n) !== 'cancelled')
      .sort(byPlan)
      .map(toDayTask),
    overdue: tasks
      .filter((n) => typeof n.plannedFor === 'string' && n.plannedFor !== '' && n.plannedFor < today && isOpen(n))
      .sort((a, b) => (a.plannedFor! < b.plannedFor! ? -1 : a.plannedFor! > b.plannedFor! ? 1 : byPlan(a, b)))
      .map(toDayTask),
    unplanned: tasks.filter((n) => !n.plannedFor && isOpen(n)).map(toDayTask),
  };
}


/** @spec UTT-REQ-1 */
export function registerScheduleActions(registry: TodoActionRegistry): void {
  registry.register('plan-node', planNode);
  registry.register('get-day', getDay);
}
