/**
 * Read actions of the todo-list capability: a node, the tree, search,
 * projects, and an existing share. The handlers are unchanged.
 */

import type { Db } from 'mongodb';
import type { McaActionCtx } from '../index';
import type { TodoActionRegistry } from './registry';

import {
  PROJECT_ACTIVITY_DAYS,
  PROJECT_ACTIVITY_EVENTS,
  PROJECT_DAY_COUNTERS,
  ListSubscriptionsSchema,
  subscriptions,
  GetTreeSchema,
  IoShareSchema,
  ListProjectsSchema,
  NodeIdSchema,
  ProjectIdSchema,
  SearchNodesSchema,
  allowedTransitionsOf,
  archiveHiddenIds,
  archivedOf,
  assigneeOf,
  autoplayOf,
  buildFormattedTree,
  childrenMapOf,
  completedAtOf,
  effectiveProgressMap,
  ensureTodoIndexes,
  escapeRegex,
  fail,
  kindOf,
  loadDependencyFields,
  loadDescendantCores,
  loadWorkspaceNodes,
  matchesTags,
  nodeNotFound,
  nodes,
  planOf,
  projectMapOf,
  projectOfNode,
  projectStatusOf,
  reportedProgressOf,
  requireShareWriter,
  requireTenant,
  reviewerOf,
  stateOf,
  tagFilterOf,
  tagsOf,
  validateInput,
  type TodoNode,
} from '../todo';
import { COLLECTIONS, collection } from '../../db';
import { getIoShare as readStoredIoShare } from '../../handlers/domains/todo-share';

/** @spec UTT-REQ-1 */
/**
 * Liveness of the action channel. Touches no tenant data, so it is the one
 * action that does not resolve the workspace (a container's health check
 * must not flip to not_ready over tenancy).
 */
export async function ping() {
  return { ok: true };
}


/** @spec UTT-REQ-1 */
/**
 * Former get-node, plus kind/state/progress and the full input/output.
 * Scope: { workspaceId, nodeId }; the effective progress reads the
 * subtree level by level ({ workspaceId, parentId: { $in } }).
 */
export async function getNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(NodeIdSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  const descendants = await loadDescendantCores(db, wsId, node.nodeId);
  const progress = effectiveProgressMap([node, ...descendants]).get(node.nodeId) ?? null;
  const state = stateOf(node);
  // TODODEP: blockers with their state, the inverse (dependents) and the semáforo.
  const depFields = await loadDependencyFields(db, wsId, node);
  // UTT-REQ-4: the nearest ancestor of kind project.
  const project = await projectOfNode(db, wsId, node);
  return {
    node: {
      nodeId: node.nodeId,
      parentId: node.parentId,
      text: node.text,
      description: node.description,
      instructions: node.instructions,
      kind: kindOf(node),
      project: project ? { nodeId: project.nodeId, name: project.name } : null,
      context: kindOf(node) === 'project' ? (node.context as string) : null,
      tags: tagsOf(node),
      state,
      blockedReason: node.blockedReason ?? null,
      blockedFrom: node.blockedFrom,
      allowedTransitions: state ? allowedTransitionsOf(node) : [],
      progress,
      reportedProgress: reportedProgressOf(node),
      input: node.input ?? null,
      output: kindOf(node) === 'task' ? (node.output ?? null) : null,
      hasInput: Boolean(node.input),
      hasOutput: kindOf(node) === 'task' && Boolean(node.output),
      ...planOf(node),
      assignee: assigneeOf(node),
      assignedAt: assigneeOf(node) ? (node.assignedAt ?? null) : null,
      reviewer: reviewerOf(node),
      reviewedAt: reviewerOf(node) ? (node.reviewedAt ?? null) : null,
      ...autoplayOf(node),
      ...depFields,
      completed: node.completed,
      collapsed: node.collapsed,
      position: node.position,
      archived: archivedOf(node),
      archivedAt: node.archivedAt ?? null,
      completedAt: completedAtOf(node),
      log: node.log ?? [],
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    },
  };
}


/** @spec UTT-REQ-1 */
/**
 * Former get-tree. Scope: find({ workspaceId }).sort({ position: 1 }),
 * capped at MAX_WORKSPACE_NODES; projected to the tree fields (no
 * instructions, log or input/output bodies). Archived nodes (and the
 * subtrees under archived ancestors) are hidden unless includeArchived.
 */
export async function getTree(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(GetTreeSchema, body);
  const allNodes = await loadWorkspaceNodes(db, wsId, {
    sort: { position: 1 },
    projection: {
      _id: 0,
      nodeId: 1,
      parentId: 1,
      text: 1,
      description: 1,
      completed: 1,
      collapsed: 1,
      position: 1,
      kind: 1,
      state: 1,
      blockedReason: 1,
      blockedFrom: 1,
      progress: 1,
      'input.format': 1,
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
  let scoped = allNodes;
  // Archive: a node is hidden when it or any ancestor is archived (the
  // cascade is computed at read time, over the whole load).
  if (!input.includeArchived) {
    const hidden = archiveHiddenIds(allNodes);
    scoped = scoped.filter((n) => !hidden.has(n.nodeId));
  }
  if (input.assignee) {
    const byId = new Map(allNodes.map((n) => [n.nodeId, n]));
    const keep = new Set<string>();
    for (const n of allNodes) {
      const a = assigneeOf(n);
      if (!a || a.kind !== input.assignee.kind || a.id !== input.assignee.id) continue;
      let cur: TodoNode | undefined = n;
      while (cur && !keep.has(cur.nodeId)) {
        keep.add(cur.nodeId);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
    }
    scoped = scoped.filter((n) => keep.has(n.nodeId));
  }
  // Reviewer filter (TODORV): same keep-set shape as the assignee filter —
  // the matching tasks plus the path to them.
  if (input.reviewer) {
    const byId = new Map(allNodes.map((n) => [n.nodeId, n]));
    const keep = new Set<string>();
    for (const n of allNodes) {
      const r = reviewerOf(n);
      if (!r || r.kind !== input.reviewer.kind || r.id !== input.reviewer.id) continue;
      let cur: TodoNode | undefined = n;
      while (cur && !keep.has(cur.nodeId)) {
        keep.add(cur.nodeId);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
    }
    scoped = scoped.filter((n) => keep.has(n.nodeId));
  }
  // Tag filter (UTT-REQ-6): same keep-set shape — the matching tasks plus
  // the path to them.
  const tagsAny = tagFilterOf(input.tagsAny);
  const tagsAll = tagFilterOf(input.tagsAll);
  if (tagsAny !== null || tagsAll !== null) {
    const byId = new Map(allNodes.map((n) => [n.nodeId, n]));
    const keep = new Set<string>();
    for (const n of allNodes) {
      if (!matchesTags(n, tagsAny, tagsAll)) continue;
      let cur: TodoNode | undefined = n;
      while (cur && !keep.has(cur.nodeId)) {
        keep.add(cur.nodeId);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
    }
    scoped = scoped.filter((n) => keep.has(n.nodeId));
  }
  // UTT-REQ-4: the project of every node, from the WHOLE load (scoping
  // must not change which project a node belongs to).
  const tree = buildFormattedTree(scoped, input.nodeId ?? null, input.depth, projectMapOf(allNodes));
  return { tree };
}


/** @spec UTT-REQ-1 */
/**
 * Former search-nodes. Scope: find({ workspaceId, text: { $regex: escaped, $options: 'i' } })
 * .sort({ updatedAt: -1 }).limit(50); breadcrumb paths from the (capped)
 * whole-workspace scan { workspaceId }. Archived nodes (and nodes under an
 * archived ancestor) are hidden unless includeArchived.
 */
export async function searchNodes(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SearchNodesSchema, body);

  const matches = await nodes(db)
    .find({ workspaceId: wsId, text: { $regex: escapeRegex(input.query), $options: 'i' } })
    .sort({ updatedAt: -1 })
    .limit(50)
    .toArray();

  // Build path for each match (root path = own text)
  const allNodes = await loadWorkspaceNodes(db, wsId, {
    projection: { nodeId: 1, parentId: 1, text: 1, archived: 1, kind: 1 },
  });
  const nodeMap = new Map(allNodes.map((n) => [n.nodeId, n]));
  // UTT-REQ-4 / UTT-REQ-6: each result's project, and the tag filter.
  const projects = projectMapOf(allNodes);
  const tagsAny = tagFilterOf(input.tagsAny);
  const tagsAll = tagFilterOf(input.tagsAll);
  // Archive: hide archived matches and matches under an archived ancestor.
  const hidden = input.includeArchived ? new Set<string>() : archiveHiddenIds(allNodes);

  function buildPath(nodeId: string): string {
    const node = nodeMap.get(nodeId);
    if (!node || !node.parentId) return node?.text ?? '';
    const parentPath = buildPath(node.parentId);
    return parentPath ? `${parentPath} / ${node.text}` : node.text;
  }

  return {
    results: matches
      .filter((n) => !hidden.has(n.nodeId))
      .filter((n) => (tagsAny === null && tagsAll === null) || matchesTags(n, tagsAny, tagsAll))
      .map((n) => ({
        nodeId: n.nodeId,
        text: n.text,
        description: n.description ?? '',
        kind: kindOf(n),
        project: projects.get(n.nodeId) ?? null,
        tags: tagsOf(n),
        state: stateOf(n),
        completed: n.completed,
        path: buildPath(n.nodeId),
        updatedAt: n.updatedAt,
      })),
  };
}


/**
 * The projects of the workspace, in tree order: every node of kind
 * project with its name, description and context, its parent, the project
 * it sits in (a nested project) and how many tasks it holds per state
 * (every task below it at any depth, archived ones left out). Archived
 * projects (and those under an archived ancestor) are hidden unless
 * includeArchived.
 * Scope: the capped whole-workspace scan { workspaceId }.
 * @spec UTT-REQ-12
 */
export async function listProjects(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(ListProjectsSchema, body);
  const all = await loadWorkspaceNodes(db, wsId, {
    sort: { position: 1 },
    projection: {
      _id: 0, nodeId: 1, parentId: 1, text: 1, description: 1, context: 1, kind: 1, state: 1, completed: 1,
      position: 1, archived: 1, archivedAt: 1, createdAt: 1, updatedAt: 1,
    },
  });
  const hidden = archiveHiddenIds(all);
  const outer = projectMapOf(all);
  const childrenMap = childrenMapOf(all);
  // Tree order (depth first by position), like get-day.
  const ordered: TodoNode[] = [];
  const visit = (parentId: string | null, guard: Set<string>) => {
    for (const kid of childrenMap.get(parentId) ?? []) {
      if (guard.has(kid.nodeId)) continue;
      guard.add(kid.nodeId);
      ordered.push(kid);
      visit(kid.nodeId, guard);
    }
  };
  visit(null, new Set());
  return {
    projects: ordered
      .filter((n) => kindOf(n) === 'project' && (input.includeArchived === true || !hidden.has(n.nodeId)))
      .map((n) => {
        const status = projectStatusOf(n, childrenMap, hidden);
        return {
          nodeId: n.nodeId,
          parentId: n.parentId,
          name: n.text,
          description: n.description ?? '',
          context: n.context as string,
          project: outer.get(n.nodeId) ?? null,
          archived: archivedOf(n),
          archivedAt: n.archivedAt ?? null,
          counts: status.counts,
          total: status.total,
          createdAt: n.createdAt,
          updatedAt: n.updatedAt,
        };
      }),
  };
}


/**
 * The status of one project: how many tasks it holds per state, which are
 * running (an agent turn in progress) and which are blocked (with the
 * reason). Counts every task below the project at any depth, the tasks of
 * the projects nested in it included; archived tasks (and those under an
 * archived node) are left out. NOT_A_PROJECT when the node is not one.
 * Scope: the capped whole-workspace scan { workspaceId }.
 * @spec UTT-REQ-12
 */
export async function getProjectStatus(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(ProjectIdSchema, body);
  const all = await loadWorkspaceNodes(db, wsId, {
    sort: { position: 1 },
    projection: {
      _id: 0, nodeId: 1, parentId: 1, text: 1, kind: 1, state: 1, completed: 1, blockedReason: 1,
      assignee: 1, channelId: 1, running: 1, archived: 1, updatedAt: 1,
    },
  });
  const project = all.find((n) => n.nodeId === input.projectId);
  if (!project) return nodeNotFound(input.projectId);
  if (kindOf(project) !== 'project') {
    return fail(
      'NOT_A_PROJECT',
      `Node "${input.projectId}" is not a project.`,
      'Get the projects of the workspace with list-projects.',
    );
  }
  // The project's own archive flag does not hide its tasks from its own
  // status: hide only what is archived BELOW it.
  const hidden = archiveHiddenIds(all.filter((n) => n.nodeId !== project.nodeId));
  const status = projectStatusOf(project, childrenMapOf(all), hidden);
  return {
    project: { nodeId: project.nodeId, name: project.text, archived: archivedOf(project) },
    counts: status.counts,
    total: status.total,
    running: status.tasks
      .filter((t) => t.running === true)
      .map((t) => ({ nodeId: t.nodeId, text: t.text, state: stateOf(t), assignee: assigneeOf(t), channelId: t.channelId ?? null })),
    blocked: status.tasks
      .filter((t) => stateOf(t) === 'blocked')
      .map((t) => ({ nodeId: t.nodeId, text: t.text, blockedReason: t.blockedReason ?? null, assignee: assigneeOf(t) })),
  };
}


/**
 * The recent activity and the daily statistics of one project, for its
 * Mission view: the newest PROJECT_ACTIVITY_EVENTS events recorded for the
 * tasks of the project and of the projects nested in it (newest first),
 * and, for each of the last PROJECT_ACTIVITY_DAYS UTC days, the counters
 * of the statistics recorded for them that day, added up (a day with no
 * statistics counts zero). Events and statistics are those the
 * TodoEventRecorder writes in `board_events` / `board_daily_stats`, keyed
 * by workspace and project node id; a board project's history continues
 * under its id. NOT_A_PROJECT when the node is not one; a node of another
 * workspace is not found.
 * Scope: the capped whole-workspace scan { workspaceId } for the nested
 * projects, then { workspaceId, projectId: { $in } } on both collections.
 * @spec UTTV-REQ-10
 */
export async function getProjectActivity(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(ProjectIdSchema, body);
  const all = await loadWorkspaceNodes(db, wsId, {
    sort: { position: 1 },
    projection: { _id: 0, nodeId: 1, parentId: 1, text: 1, kind: 1 },
  });
  const project = all.find((n) => n.nodeId === input.projectId);
  if (!project) return nodeNotFound(input.projectId);
  if (kindOf(project) !== 'project') {
    return fail(
      'NOT_A_PROJECT',
      `Node "${input.projectId}" is not a project.`,
      'Get the projects of the workspace with list-projects.',
    );
  }
  // The project and every project below it, at any depth.
  const childrenMap = childrenMapOf(all);
  const projectIds: string[] = [];
  const seen = new Set<string>();
  const visit = (n: TodoNode) => {
    if (seen.has(n.nodeId)) return;
    seen.add(n.nodeId);
    if (kindOf(n) === 'project') projectIds.push(n.nodeId);
    for (const kid of childrenMap.get(n.nodeId) ?? []) visit(kid);
  };
  visit(project);

  const events = await collection(db, COLLECTIONS.boardEvents)
    .find(
      { workspaceId: wsId, projectId: { $in: projectIds } },
      { projection: { _id: 0, eventId: 1, projectId: 1, taskId: 1, taskTitle: 1, eventType: 1, actor: 1, timestamp: 1, details: 1 } },
    )
    // Insertion order breaks a tie of the same millisecond.
    .sort({ timestamp: -1, _id: -1 })
    .limit(PROJECT_ACTIVITY_EVENTS)
    .toArray();

  const today = new Date();
  const dates: string[] = [];
  for (let i = PROJECT_ACTIVITY_DAYS - 1; i >= 0; i--) {
    dates.push(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i)).toISOString().slice(0, 10));
  }
  const stats = await collection(db, COLLECTIONS.boardDailyStats)
    .find({ workspaceId: wsId, projectId: { $in: projectIds }, date: { $in: dates } }, { projection: { _id: 0 } })
    .toArray();
  const daily = dates.map((date) => {
    const day: Record<string, number | string> = { date };
    for (const counter of PROJECT_DAY_COUNTERS) {
      day[counter] = stats
        .filter((s) => s.date === date)
        .reduce((sum, s) => sum + (s[counter] as number), 0);
    }
    return day;
  });

  return { project: { nodeId: project.nodeId, name: project.text }, events, daily };
}


/**
 * The caller's share of a task's io: { shareId, publicUrl } or null.
 * owner/admin/write only.
 * @spec TODOOV-REQ-4
 */
export async function getIoShare(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(IoShareSchema, body);
  const userId = await requireShareWriter(db, wsId, input.callerUserId);
  return readStoredIoShare(db, wsId, userId, { nodeId: input.nodeId, io: input.io });
}


/** @spec UTT-REQ-1 */
export function registerReadActions(registry: TodoActionRegistry): void {
  registry.register('list-todo-subscriptions', listTodoSubscriptions);
  registry.register('ping', ping);
  registry.register('get-node', getNode);
  registry.register('get-tree', getTree);
  registry.register('search-nodes', searchNodes);
  registry.register('list-projects', listProjects);
  registry.register('get-project-status', getProjectStatus);
  registry.register('get-project-activity', getProjectActivity);
  registry.register('get-io-share', getIoShare);
}

/**
 * The calling conversation's (or an explicit channelId's) to-do
 * subscriptions: { subscriptions: [...] }.
 * @spec UTT-REQ-1
 */
export async function listTodoSubscriptions(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(ListSubscriptionsSchema, body);
  const svc = subscriptions();
  if (!svc) return fail('UNAVAILABLE', 'To-do event subscriptions are not available.', undefined, 503);
  const channelId = input.channelId ?? input.callerChannelId;
  if (!channelId) {
    return fail(
      'INVALID_INPUT',
      'A channelId is required to list subscriptions.',
      'Pass channelId, or call this from an agent conversation (its channel is used).',
    );
  }
  const all = await svc.listByChannel(channelId);
  const subs = all.filter((s) => s.workspaceId === wsId);
  return {
    subscriptions: subs.map((s) => ({
      subscriptionId: s.subscriptionId,
      workspaceId: s.workspaceId,
      channelId: s.channelId,
      agentId: s.agentId,
      filter: s.filter,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    })),
  };
}

