/**
 * Write actions of the todo-list capability. The handlers are unchanged.
 */

import type { Db, Document } from 'mongodb';
import type { McaActionCtx } from '../index';
import type { TodoActionRegistry } from './registry';
import type { TodoAutoplayService } from '../../services/todo-autoplay-service';
import { shareIo, unshareIo } from '../../handlers/domains/todo-share';
import { COLLECTIONS, collection } from '../../db';
import { SYSTEM_ACTOR, assignedLog, pushLogEntry, resolveActor } from '../todo-log';
import { advanceWorkflowOfTask } from '../../services/workflow-action-bridge';
import {
  actorFromLogActor,
  emitTaskAssigned,
  emitTaskBlocked,
  emitTaskCompleted,
  emitTaskCreated,
  emitTaskDeleted,
  emitTaskDependencyAdded,
  emitTaskDependencyRemoved,
  emitTaskMoved,
  emitTaskOutputDelivered,
  emitTaskProgress,
  emitTaskStarted,
  emitTaskStateChanged,
  emitTaskUnassigned,
  emitTaskUpdated,
} from '../../services/todo-event-emitters';
import {
  allowedTransitionsOf,
  archivedOf,
  assigneeOf,
  closeRunnerSessions,
  collectSubtree,
  completedAtOf,
  dependenciesOf,
  describeIO,
  emitFor,
  ensureTodoIndexes,
  fail,
  generateId,
  groupInTask,
  isContainer,
  kindOf,
  loadWorkspaceNodes,
  nodeNotFound,
  nodeSummary,
  nodes,
  normalizeFileIO,
  normalizeTags,
  notAProject,
  notATask,
  notFound,
  notifyReviewer,
  outputLogEntry,
  outputMismatch,
  outputRefOf,
  projectInTask,
  purgeDependencyReferences,
  reindexSiblings,
  reorderSiblings,
  reportedProgressOf,
  requireAutoplay,
  requireCaller,
  requireOverwrite,
  requireShareWriter,
  requireTenant,
  resolveAssignee,
  scheduleDependentsOf,
  scheduleFor,
  scheduleUnassigned,
  stateOf,
  storeIO,
  subscriptions,
  tagsOf,
  toggleChecklistItem,
  validateInput,
  workingTaskIn,
  wouldCreateCycle,
  writeNode,
  writeStateTransition,
  AddDependencySchema,
  AddLogEntrySchema,
  AddNodeSchema,
  ArchiveFinishedSchema,
  AssignNodeSchema,
  BLOCKED_FROM_STATES,
  IoShareSchema,
  MoveNodeSchema,
  NodeIdSchema,
  RemoveDependencySchema,
  STATE_TRANSITIONS,
  SetArchivedSchema,
  SetInputSchema,
  SetKindSchema,
  SetOutputSchema,
  SetProgressSchema,
  SetStateSchema,
  SubscribeSchema,
  TASK_KINDS_FILTER,
  ToggleInstructionItemSchema,
  UnshareIoSchema,
  UnsubscribeSchema,
  UpdateNodeSchema,
  autoplay,
  type NodeKind,
  type NodeState,
  type TodoNode,
} from '../todo';

/** @spec UTT-REQ-1 */
/**
 * Former add-node. Scope: parent check { workspaceId, nodeId: parentId };
 * position = countDocuments({ workspaceId, parentId }) (non-atomic append,
 * as before); insertOne with workspaceId.
 * `kind` defaults to task, a task's `state` to pending. A group cannot go
 * inside a task, has no state, and `blocked` needs a reason (set-state).
 */
export async function addNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(AddNodeSchema, body);
  const parentId = input.parentId ?? null;
  const kind: NodeKind = input.kind ?? 'task';
  if (kind !== 'task' && input.state !== undefined) {
    return fail('INVALID_INPUT', `A ${kind} has no state.`, `Omit "state" when kind is "${kind}".`);
  }
  if (kind !== 'task' && input.expectedOutput !== undefined) {
    return fail('INVALID_INPUT', `A ${kind} has no output.`, `Omit "expectedOutput" when kind is "${kind}".`);
  }
  // UTT-REQ-2 / UTT-REQ-6: only a project has a context, only a task has tags.
  if (kind !== 'project' && input.context !== undefined) {
    return fail('INVALID_INPUT', `A ${kind} has no context.`, 'Pass "context" only with kind "project".');
  }
  if (kind !== 'task' && input.tags !== undefined) {
    return fail('INVALID_INPUT', `A ${kind} has no tags.`, `Omit "tags" when kind is "${kind}".`);
  }
  if (input.state === 'blocked') {
    return fail(
      'REASON_REQUIRED',
      'A task cannot be created blocked.',
      'Create it, then call set-state with state "blocked" and a reason.',
    );
  }

  // Validate parent exists in this workspace — a wrong or truncated parentId
  // must fail loudly instead of silently creating an invisible orphan node.
  let parent: { text?: string; kind?: NodeKind } | null = null;
  if (parentId !== null) {
    parent = await nodes(db).findOne(
      { workspaceId: wsId, nodeId: parentId },
      { projection: { _id: 1, text: 1, kind: 1 } },
    );
    if (!parent) {
      return notFound(
        `Parent node not found: ${parentId}`,
        'The parentId does not exist in this workspace. Get valid IDs with get-tree or search-nodes — the ID may be truncated or belong to another workspace.',
      );
    }
    if (kind === 'group' && kindOf(parent) === 'task') return groupInTask();
    // UTT-REQ-3: a project sits at the root, in a group or in a project.
    if (kind === 'project' && kindOf(parent) === 'task') return projectInTask();
  }

  // Determine position: append at end of siblings
  const siblingCount = await nodes(db).countDocuments({ workspaceId: wsId, parentId });

  const now = Date.now();
  const state: NodeState | null = kind === 'task' ? (input.state ?? 'planning') : null;
  const node: TodoNode = {
    nodeId: generateId('tn'),
    parentId,
    workspaceId: wsId,
    text: input.text,
    description: input.description ?? '',
    instructions: input.instructions ?? '',
    completed: state === 'done',
    collapsed: false,
    position: siblingCount,
    log: [],
    createdAt: now,
    updatedAt: now,
    kind,
    input: null,
    unarchivedAt: null,
    // APO-REQ-6: written on every node (no review conversation yet).
    reviewChannelId: null,
    reviewPending: false,
    // APO-REQ-8: written on every node (a task cannot be created blocked).
    blockedFrom: null,
    ...(state !== null
      ? {
          state,
          blockedReason: null,
          progress: state === 'done' ? 100 : null,
          output: null,
          tags: normalizeTags(input.tags ?? []),
        }
      : {}),
    ...(kind === 'project' ? { context: input.context ?? '' } : {}),
    ...(input.expectedOutput !== undefined ? { expectedOutput: input.expectedOutput } : {}),
  };
  await nodes(db).insertOne(node);

  // todo.task_created (todo/events spec — board parity with task_created).
  const createdActor = actorFromLogActor(await resolveActor(db, wsId, ctx, body));
  emitFor(wsId, node, (svc, ws) =>
    emitTaskCreated(svc, ws, node, parent?.text ?? null, createdActor),
  );

  return {
    node: {
      nodeId: node.nodeId,
      parentId: node.parentId,
      text: node.text,
      description: node.description,
      instructions: node.instructions,
      kind,
      state,
      blockedReason: null,
      reportedProgress: reportedProgressOf(node),
      expectedOutput: kind === 'task' ? (node.expectedOutput ?? null) : null,
      context: kind === 'project' ? (node.context as string) : null,
      tags: tagsOf(node),
      completed: node.completed,
      collapsed: node.collapsed,
      position: node.position,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
    },
    parentText: parent?.text ?? null,
  };
}


/** @spec TODOAP-REQ-14 */
/**
 * Former update-node. Scope: findOneAndUpdate({ workspaceId, nodeId }, { $set }, 'after').
 * `expectedOutput` ({ format, description?, fileType?, fields? }, null
 * clears it) is the output a task declares it delivers (TODOAP-REQ-14);
 * groups have none (NOT_A_TASK).
 */
export async function updateNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(UpdateNodeSchema, body);
  const $set: Record<string, unknown> = { updatedAt: Date.now() };
  if (input.text !== undefined) $set.text = input.text;
  if (input.description !== undefined) $set.description = input.description;
  if (input.instructions !== undefined) $set.instructions = input.instructions;
  const filter: Document = { workspaceId: wsId, nodeId: input.nodeId };
  if (input.expectedOutput !== undefined || input.context !== undefined || input.tags !== undefined) {
    const current = await nodes(db).findOne(filter, { projection: { _id: 0, kind: 1 } });
    if (!current) return nodeNotFound(input.nodeId);
    if (input.expectedOutput !== undefined) {
      if (isContainer(current)) return notATask(input.nodeId, 'output', kindOf(current));
      $set.expectedOutput = input.expectedOutput;
    }
    // UTT-REQ-6: only a task has tags; the list is replaced, normalised.
    if (input.tags !== undefined) {
      if (isContainer(current)) return notATask(input.nodeId, 'tags', kindOf(current));
      $set.tags = normalizeTags(input.tags);
    }
    // UTT-REQ-2: only a project has a context.
    if (input.context !== undefined) {
      if (kindOf(current) !== 'project') return notAProject(input.nodeId);
      $set.context = input.context;
    }
    // The kind the checks were made against guards the write.
    filter.kind = kindOf(current) === 'task' ? TASK_KINDS_FILTER : kindOf(current);
  }
  const node = await nodes(db).findOneAndUpdate(filter, { $set }, { returnDocument: 'after' });
  if (!node) return nodeNotFound(input.nodeId);
  // todo.task_updated (todo/events spec — board parity with task_updated).
  const updateActor = actorFromLogActor(await resolveActor(db, wsId, ctx, body));
  const updatedFields = Object.keys(input).filter(
    (k) => k !== 'nodeId' && k !== 'callerUserId' && k !== 'callerAgentId' && k !== 'callerChannelId',
  );
  emitFor(wsId, node, (svc, ws) =>
    emitTaskUpdated(svc, ws, node, updateActor, updatedFields),
  );
  return {
    node: {
      nodeId: node.nodeId,
      text: node.text,
      description: node.description,
      instructions: node.instructions,
      expectedOutput: kindOf(node) === 'task' ? (node.expectedOutput ?? null) : null,
      context: kindOf(node) === 'project' ? (node.context as string) : null,
      tags: tagsOf(node),
      updatedAt: node.updatedAt,
    },
  };
}


/** @spec UTT-REQ-1 */
/**
 * Former toggle-complete. Scope: findOne({ workspaceId, nodeId });
 * updateMany({ workspaceId, nodeId: { $in: [node + descendants] } });
 * one log entry on the toggled node; re-read.
 *
 * With states it is the checkbox shortcut: a task that is not done goes to
 * `done` (progress 100, reason cleared) with every descendant task; a done
 * task goes back to `pending` with every done descendant (their automatic
 * 100% is cleared). It bypasses the transition table on purpose (the old
 * boolean toggle had no states). Groups are rejected.
 */
export async function toggleComplete(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(NodeIdSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'completion', kindOf(node));
  // A cancelled task toggles back to pending (reopen), never to done:
  // the checkbox is the restore path too (Pablo, 2026-10-30).
  const toggleFrom = stateOf(node) as NodeState;
  const newCompleted = toggleFrom !== 'done' && toggleFrom !== 'cancelled';
  const now = Date.now();

  // Toggle the node + cascade to all descendants (a task contains only tasks)
  const descendantIds = await collectSubtree(db, wsId, input.nodeId);
  const allIds = [input.nodeId, ...descendantIds];

  if (newCompleted) {
    await nodes(db).updateMany(
      { workspaceId: wsId, nodeId: { $in: allIds }, kind: TASK_KINDS_FILTER },
      { $set: { state: 'done', completed: true, progress: 100, blockedReason: null, blockedFrom: null, autoWakeCount: 0, startFailCount: 0, completedAt: now, updatedAt: now } },
    );
    // TODODEP release: every task that just reached done may unblock dependents.
    await scheduleDependentsOf(db, wsId, allIds);
  } else {
    const reopened = await nodes(db)
      .find({
        workspaceId: wsId,
        nodeId: { $in: allIds },
        kind: TASK_KINDS_FILTER,
        $or: [{ state: 'done' }, { state: 'cancelled' }, { state: { $exists: false }, completed: true }],
      })
      .project<{ nodeId: string }>({ nodeId: 1 })
      .toArray();
    const reopenedIds = reopened.map((n) => n.nodeId);
    await nodes(db).updateMany(
      { workspaceId: wsId, nodeId: { $in: reopenedIds } },
      { $set: { state: 'pending', completed: false, autoWakeCount: 0, startFailCount: 0, completedAt: null, updatedAt: now } },
    );
    // Leaving done clears the automatic 100 and keeps any other value.
    await nodes(db).updateMany(
      { workspaceId: wsId, nodeId: { $in: reopenedIds }, progress: 100 },
      { $set: { progress: null } },
    );
  }

  // Add log entry to the toggled node (exact wording the UI/tests expect)
  const suffix =
    descendantIds.length > 0
      ? ` (and ${descendantIds.length} descendant${descendantIds.length > 1 ? 's' : ''})`
      : '';
  const toggleActor = await resolveActor(db, wsId, ctx, body);
  await pushLogEntry(
    db,
    wsId,
    input.nodeId,
    newCompleted ? `Marked as completed${suffix}` : `Marked as not completed${suffix}`,
    toggleActor,
  );

  const updated = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!updated) return nodeNotFound(input.nodeId);
  if (newCompleted && updated.runner) void closeRunnerSessions(db, wsId, updated);
  // todo.task_completed / task_state_changed (todo/events spec): the
  // toggle is the "Complete" shortcut — completed when ticking, the
  // generic transition when reopening (done → pending).
  {
    const evActor = actorFromLogActor(toggleActor);
    if (newCompleted) {
      emitFor(wsId, updated, (svc, ws) =>
        emitTaskCompleted(svc, ws, updated, stateOf(node) ?? 'pending', 'done', evActor, outputRefOf(updated)),
      );
    } else {
      emitFor(wsId, updated, (svc, ws) =>
        emitTaskStateChanged(svc, ws, updated, toggleFrom, 'pending', evActor),
      );
    }
  }
  // Workflow hook (UTTX-REQ-2): every task a workflow created that this
  // toggle completed advances its execution with the task's output; one
  // whose output gate rejects it is sent back to working, and the answer
  // carries the toggled node as it is after that.
  let answered = updated;
  if (newCompleted) {
    const workflowTasks = await nodes(db)
      .find({ workspaceId: wsId, nodeId: { $in: allIds }, kind: TASK_KINDS_FILTER, workflowExecutionId: { $exists: true } })
      .toArray();
    for (const task of workflowTasks) {
      const sentBack = await advanceWorkflowOfTask(db, wsId, task);
      if (sentBack && task.nodeId === input.nodeId) {
        const sentBackNode = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
        if (sentBackNode) answered = sentBackNode;
      }
    }
  }
  return {
    node: {
      nodeId: answered.nodeId,
      text: answered.text,
      description: answered.description,
      state: stateOf(answered),
      reportedProgress: reportedProgressOf(answered),
      completed: answered.completed,
      updatedAt: answered.updatedAt,
    },
  };
}


/** @spec UTT-REQ-1 */
/** Former toggle-collapse. Scope: findOne then findOneAndUpdate({ workspaceId, nodeId }). */
export async function toggleCollapse(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(NodeIdSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  const updated = await nodes(db).findOneAndUpdate(
    { workspaceId: wsId, nodeId: input.nodeId },
    { $set: { collapsed: !node.collapsed, updatedAt: Date.now() } },
    { returnDocument: 'after' },
  );
  if (!updated) return nodeNotFound(input.nodeId);
  return {
    node: {
      nodeId: updated.nodeId,
      text: updated.text,
      description: updated.description,
      completed: updated.completed,
      collapsed: updated.collapsed,
      updatedAt: updated.updatedAt,
    },
  };
}


/** @spec UTT-REQ-1 */
/**
 * Former move-node. Scope: findOne({ workspaceId, nodeId }); circular
 * check via collectSubtree; parent check { workspaceId, nodeId: newParentId };
 * cross-parent: countDocuments({ workspaceId, parentId: new }) → clamp
 * [0, len], updateMany({ workspaceId, parentId: new, position: { $gte } }, $inc),
 * updateOne({ workspaceId, nodeId }, $set), reindexSiblings(old) without
 * updatedAt; same-parent: reorderSiblings with updatedAt on all siblings.
 * Moves to root (null) skip the circular and parent checks, as before.
 */
export async function moveNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(MoveNodeSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  const oldParentId = node.parentId ?? null;
  // Distinguish omitted (undefined) from explicit null:
  //   omitted  → keep current parent, only reorder among siblings
  //   null     → move to root (parentId = null)
  const newParentId = input.newParentId === undefined ? oldParentId : input.newParentId;

  // Circular check: newParent can't be the node itself or inside its subtree
  if (newParentId) {
    if (newParentId === input.nodeId) {
      return fail('CIRCULAR_MOVE', 'Cannot move a node into itself.');
    }
    const subtree = await collectSubtree(db, wsId, input.nodeId);
    if (subtree.includes(newParentId)) {
      return fail('CIRCULAR_MOVE', 'Cannot move a node into its own subtree.');
    }
    // Validate new parent exists in this workspace — prevents orphan nodes
    const parent = await nodes(db).findOne(
      { workspaceId: wsId, nodeId: newParentId },
      { projection: { _id: 1, kind: 1 } },
    );
    if (!parent) {
      return notFound(
        `Parent node not found: ${newParentId}`,
        'The newParentId does not exist in this workspace. Get valid IDs with get-tree or search-nodes — the ID may be truncated or belong to another workspace.',
      );
    }
    // A task contains only tasks (and a task's subtree holds no groups, so
    // checking the moved node itself is enough).
    // UTT-REQ-3: neither does a project go into a task.
    if (kindOf(parent) === 'task') {
      if (kindOf(node) === 'project') return projectInTask();
      if (kindOf(node) === 'group') return groupInTask();
    }
  }

  const now = Date.now();

  if (oldParentId !== newParentId) {
    // Shift positions in the new parent's children to make room
    const newSiblingCount = await nodes(db).countDocuments({ workspaceId: wsId, parentId: newParentId ?? null });
    const clampedPos = Math.min(Math.max(0, input.newPosition), newSiblingCount);

    await nodes(db).updateMany(
      {
        workspaceId: wsId,
        parentId: newParentId ?? null,
        position: { $gte: clampedPos },
      },
      { $inc: { position: 1 } },
    );

    // Move the node
    await nodes(db).updateOne(
      { workspaceId: wsId, nodeId: input.nodeId },
      { $set: { parentId: newParentId, position: clampedPos, updatedAt: now } },
    );

    // Reindex old siblings
    await reindexSiblings(db, wsId, oldParentId);
  } else {
    // Same parent, just reorder
    await reorderSiblings(db, wsId, oldParentId, input.nodeId, input.newPosition);
  }

  const moved = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!moved) return nodeNotFound(input.nodeId);
  // todo.task_moved (todo/events spec — board parity with task_moved for
  // the tree's reparenting; state moves are task_state_changed & co).
  {
    const moveActor = await resolveActor(db, wsId, ctx, body);
    const newParentText = moved.parentId
      ? (await nodes(db).findOne({ workspaceId: wsId, nodeId: moved.parentId }, { projection: { _id: 0, text: 1 } }))?.text ?? null
      : null;
    emitFor(wsId, moved, (svc, ws) =>
      emitTaskMoved(svc, ws, moved, oldParentId, newParentText, moved.position ?? 0, actorFromLogActor(moveActor)),
    );
  }
  return {
    node: {
      nodeId: moved.nodeId,
      text: moved.text,
      description: moved.description,
      completed: moved.completed,
      parentId: moved.parentId,
      position: moved.position,
      updatedAt: moved.updatedAt,
    },
  };
}


/** @spec UTT-REQ-1 */
/**
 * Former delete-node. Scope: findOne({ workspaceId, nodeId });
 * deleteMany({ workspaceId, nodeId: { $in: [subtree + node] } });
 * reindexSiblings(parentId).
 */
export async function deleteNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(NodeIdSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);

  // Collect all descendant IDs (recursive)
  const toDelete = await collectSubtree(db, wsId, input.nodeId);
  toDelete.push(input.nodeId);
  const withRunner = await nodes(db)
    .find({ workspaceId: wsId, nodeId: { $in: toDelete }, runner: { $exists: true } })
    .toArray();

  const result = await nodes(db).deleteMany({
    workspaceId: wsId,
    nodeId: { $in: toDelete },
  });

  for (const n of withRunner) void closeRunnerSessions(db, wsId, n);
  // TODODEP cleanup: no task keeps waiting on a deleted node (zero orphans).
  await purgeDependencyReferences(db, wsId, toDelete);

  // Reindex sibling positions
  await reindexSiblings(db, wsId, node.parentId);

  if (result.deletedCount === 0) return nodeNotFound(input.nodeId);
  // todo.task_deleted (todo/events spec — board parity with task_archived:
  // deletion is the tree's removal).
  const deleteActor = actorFromLogActor(await resolveActor(db, wsId, ctx, body));
  emitFor(wsId, node, (svc, ws) =>
    emitTaskDeleted(svc, ws, node, toDelete.length - 1, deleteActor),
  );
  return {
    deleted: true as const,
    nodeId: input.nodeId,
    node: { text: node.text, description: node.description, completed: node.completed },
  };
}


/**
 * Archive or unarchive one node (archive — this file's section). Archiving
 * sets `archived: true` + `archivedAt`, logs "archived" / "unarchived"
 * (TODOLG-REQ-1) and emits todo.task_updated; the frontend also refreshes
 * through the write-tool broadcast (todo_node_changed). ARCHIVING DOES NOT
 * CASCADE: only the named node is archived, and a node with non-archived
 * children is rejected (HAS_ACTIVE_CHILDREN) — archive the children first
 * or the whole branch bottom-up. Unarchiving a node whose parent is still
 * archived is allowed but pointless: it stays hidden until its ancestors
 * are unarchived too (reads cascade down). Unarchiving does not touch the
 * descendants. Groups can be archived like tasks. A PROJECT is the
 * exception to HAS_ACTIVE_CHILDREN: it archives whatever is below it
 * (UTT-REQ-2, UTT-REQ-12) — its subtree is hidden with it at read time and
 * returns when the project is restored. Idempotent: archiving an
 * archived node (or unarchiving an active one) is a no-op. A task in
 * `working` is not archived, nor a project with a working task below it
 * (TASK_WORKING, UTT-REQ-26); every other state archives unchanged.
 * Scope: findOne + writeNode({ workspaceId, nodeId }); archiving a project
 * adds the capped whole-workspace scan { workspaceId }.
 * @spec UTT-REQ-26
 */
export async function setArchived(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetArchivedSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (archivedOf(node) === input.archived) return { node: nodeSummary(node) };

  // A project archives as a whole (UTT-REQ-2, UTT-REQ-12): what is below it
  // is hidden with it at read time and comes back when it is restored.
  if (input.archived && kindOf(node) !== 'project') {
    const activeChild = await nodes(db).findOne(
      { workspaceId: wsId, parentId: input.nodeId, archived: { $ne: true } },
      { projection: { _id: 0, nodeId: 1, text: 1 } },
    );
    if (activeChild) {
      return fail(
        'HAS_ACTIVE_CHILDREN',
        `Cannot archive "${node.text}": it still has non-archived children (e.g. "${activeChild.text}").`,
        'Archive the children first (bottom-up), or delete them.',
      );
    }
  }

  // A task someone is on is not archived, nor a project with one below it
  // (UTT-REQ-26): an archived node is hidden and outside the autoplay.
  if (input.archived) {
    const working = await workingTaskIn(db, wsId, node);
    if (working) {
      return fail(
        'TASK_WORKING',
        working.nodeId === node.nodeId
          ? `Cannot archive "${node.text}": it is being worked on (state "working").`
          : `Cannot archive "${node.text}": the task "${working.text}" below it is being worked on (state "working").`,
        'Wait for the task to leave "working", or move it to "pending" first.',
      );
    }
  }

  const actor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    // UTT-REQ-23: a restore is stamped, so the auto-archive rule leaves the
    // task alone until it is completed again.
    $set: input.archived
      ? { archived: true, archivedAt: Date.now() }
      : { archived: false, archivedAt: null, unarchivedAt: Date.now() },
    log: { text: input.archived ? 'archived' : 'unarchived', actor },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // todo.task_updated (todo/events spec): the archive flag changed.
  emitFor(wsId, updated, (svc, ws) =>
    emitTaskUpdated(svc, ws, updated, actorFromLogActor(actor), ['archived']),
  );
  return { node: nodeSummary(updated) };
}


/** @spec UTT-REQ-1 */
/**
 * Bulk-archive finished work to keep the tree clean: every task whose
 * state is done (and cancelled, unless includeCancelled: false) that is
 * not archived yet. With olderThanDays, only tasks finished at least that
 * many days ago are archived (completedAt — stored on the done/cancelled
 * transitions, derived for legacy nodes from the log, else updatedAt);
 * younger finished tasks are skipped, so this powers the frontend
 * auto-archive setting ("archive finished tasks older than N days")
 * without touching fresh work. Each archived node is written exactly like
 * set-archived (archivedAt + "archived" log + task_updated event); nodes
 * with non-archived children are skipped (HAS_ACTIVE_CHILDREN is never
 * raised here — a bulk sweep must not fail midway). Returns the counts:
 * { archived, skipped }.
 * Scope: the capped whole-workspace scan { workspaceId } + one writeNode
 * per archived task.
 * @spec UTT-REQ-1
 */
export async function archiveFinished(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(ArchiveFinishedSchema, body);
  const includeCancelled = input.includeCancelled !== false;
  const olderThan = input.olderThanDays !== undefined ? Date.now() - input.olderThanDays * 24 * 60 * 60 * 1000 : null;

  const all = await loadWorkspaceNodes(db, wsId, {
    projection: {
      _id: 0,
      nodeId: 1,
      parentId: 1,
      text: 1,
      kind: 1,
      state: 1,
      completed: 1,
      log: 1,
      updatedAt: 1,
      archived: 1,
      completedAt: 1,
    },
  });
  // A node with an active (non-archived) child is skipped: archiving it
  // would orphan the child from every default view.
  const hasActiveChild = new Set(all.filter((n) => n.parentId && !archivedOf(n)).map((n) => n.parentId!));

  let archived = 0;
  let skipped = 0;
  const actor = await resolveActor(db, wsId, ctx, body);
  for (const node of all) {
    if (archivedOf(node) || isContainer(node) || hasActiveChild.has(node.nodeId)) continue;
    const state = stateOf(node);
    if (state !== 'done' && !(includeCancelled && state === 'cancelled')) continue;
    const finishedAt = completedAtOf(node);
    if (olderThan !== null && (finishedAt === null || finishedAt > olderThan)) {
      skipped += 1;
      continue;
    }
    const updated = await writeNode(db, wsId, node.nodeId, {
      $set: { archived: true, archivedAt: Date.now() },
      log: { text: 'archived', actor },
    });
    if (updated) {
      archived += 1;
      emitFor(wsId, updated, (svc, ws) =>
        emitTaskUpdated(svc, ws, updated, actorFromLogActor(actor), ['archived']),
      );
    }
  }
  return { archived, skipped };
}


/** @spec TODOAP-REQ-7 */
/**
 * Former add-log-entry. Scope: findOneAndUpdate({ workspaceId, nodeId }, { $push log, $set updatedAt }, 'after').
 * A log entry is reported progress: it resets the re-wake count (TODOAP-REQ-7).
 */
export async function addLogEntry(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(AddLogEntrySchema, body);
  const logActor = await resolveActor(db, wsId, ctx, body);
  const node = await writeNode(db, wsId, input.nodeId, {
    $set: { autoWakeCount: 0, startFailCount: 0 },
    log: { text: input.text, actor: logActor },
  });
  if (!node) return nodeNotFound(input.nodeId);
  // todo.task_progress (todo/events spec — a log entry is the to-do list's
  // progress note; board parity with task_progress_note).
  emitFor(wsId, node, (svc, ws) =>
    emitTaskProgress(svc, ws, node, null, input.text, actorFromLogActor(logActor)),
  );
  return {
    node: {
      nodeId: node.nodeId,
      text: node.text,
      description: node.description,
      completed: node.completed,
      log: node.log ?? [],
      updatedAt: node.updatedAt,
    },
  };
}


/**
 * Move a task to another state along allowedTransitionsOf (STATE_TRANSITIONS;
 * a blocked task unblocks only to the state it was blocked from — working
 * or review, APO-REQ-8 — and an unblock to review logs the reply without
 * waking the worker and queues a review round). `blocked` needs a
 * reason (stored as blockedReason, cleared on leaving); entering `review`
 * or `done` sets progress 100 and leaving them for an open state clears a
 * stored 100 (other values are kept). Setting the
 * current state is a no-op, except `blocked` with a new reason, which
 * updates the reason. Logs "from → to[: reason]". A task entering
 * `working` also pulls its pending ancestors into `working`, each with
 * log "Auto: child started working" (no automatic reverse in v1).
 * Autoplay (TODOAP): every transition resets the re-wake count and leaving
 * `working` clears `running` (writeStateTransition); `reply` (blocked or
 * review → working only) logs "Reply: <text>" (blocked) or "Sent back:
 * <text>" (review) and, when the task has a conversation, posts it there
 * as the caller's message ("Sent back from review: <text>" for review)
 * and wakes the agent at once only when it has no playing runner — with
 * one, the task is left stuck and the runner's cycle runs (slots
 * honoured, TODOAP-REQ-24); entering pending/review/done runs the
 * assignee agent's scheduling cycle.
 * Scope: findOne + findOneAndUpdate({ workspaceId, nodeId, state guard })
 * + the pending-ancestor walk when entering `working`.
 * A person moving an agent's pending task to working leaves it pending,
 * first in that agent's autoplay queue (`queueHeadAt`), with a log entry;
 * the answer's transition is pending → pending.
 * @spec TODOAP-REQ-36
 * @spec TODOAP-REQ-21
 * @spec TODOAP-REQ-24
 * @spec APO-REQ-2
 * @spec APO-REQ-8
 */
export async function setState(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetStateSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'state', kindOf(node));
  const from = stateOf(node) as NodeState;
  const to = input.state;
  const reason = input.reason?.trim() || null;

  if (to === 'blocked' && !reason) {
    return fail(
      'REASON_REQUIRED',
      'A blocked task needs a reason.',
      'Pass "reason": what is missing or who the task is waiting for.',
    );
  }
  const reply = input.reply?.trim() || null;
  const sentBack = from === 'review';
  // APO-REQ-8: a blocked task is unblocked to the state it was blocked
  // from — working, or review for a task blocked while in review (the
  // transition check below refuses the other one).
  const replies =
    from === 'blocked' ? (BLOCKED_FROM_STATES as readonly NodeState[]).includes(to) : sentBack && to === 'working';
  if (input.reply !== undefined && (!replies || !reply)) {
    return fail(
      'INVALID_INPUT',
      '"reply" answers a blocked task or sends a review task back: use it only to unblock a blocked task (to the state it was blocked from) or with state "working" on a review task.',
      'Omit "reply", or unblock a blocked task / move a review task to "working" with it.',
    );
  }

  if (from === to) {
    if (to !== 'blocked' || reason === node.blockedReason) {
      return { node: nodeSummary(node), transition: { from, to } };
    }
    const updated = await writeNode(db, wsId, input.nodeId, {
      $set: { blockedReason: reason },
      log: { text: `Blocked: ${reason}`, actor: await resolveActor(db, wsId, ctx, body) },
    });
    if (!updated) return nodeNotFound(input.nodeId);
    return { node: nodeSummary(updated), transition: { from, to } };
  }

  const allowed = allowedTransitionsOf(node);
  if (!allowed.includes(to)) {
    return fail(
      'INVALID_TRANSITION',
      `Cannot move a task from "${from}" to "${to}".`,
      from === 'blocked'
        ? `Allowed from "${from}": ${allowed.join(', ')} (it was blocked from "${node.blockedFrom}" and returns there when unblocked).`
        : `Allowed from "${from}": ${allowed.join(', ')}.`,
    );
  }

  const actor = await resolveActor(db, wsId, ctx, body);

  // Autoplay only (APO-REQ-2): a person never starts an agent's task. Moved
  // from pending to working by hand (a state change in the app, a drop on
  // the Working column — every path comes here), the task stays pending and
  // waits first in its agent's autoplay queue, which starts it at the next
  // free slot.
  const assigned = assigneeOf(node);
  if (from === 'pending' && to === 'working' && assigned?.kind === 'agent' && actor.kind === 'user') {
    const queued = await writeNode(db, wsId, input.nodeId, {
      $set: { queueHeadAt: Date.now() },
      guard: { state: 'pending' },
      log: { text: 'Waits for autoplay: first in its agent\'s queue', actor },
    });
    if (!queued) {
      return fail('CONFLICT', 'The task changed while updating its state.', 'Read it again and retry.', 409);
    }
    scheduleFor(wsId, queued);
    return { node: nodeSummary(queued), transition: { from, to: 'pending' as NodeState } };
  }

  // A reply answers a blocked task (TODOAP-REQ-36): logged as "Reply: <text>"
  // and, when the task has a conversation, posted there by the caller and
  // the agent woken with it. From review it is the send-back note
  // (TODOAP-REQ-21): logged as "Sent back: <text>" and posted as
  // "Sent back from review: <text>" so the agent knows why.
  let delivery: { svc: TodoAutoplayService; userId: string } | null = null;
  if (reply) {
    // Unblocking back to review (APO-REQ-8) wakes no worker: the reply is
    // logged and the reviewer gets a new review round (notifyReviewer).
    if (node.channelId && to === 'working') {
      const svc = requireAutoplay();
      const caller = await requireCaller(db, wsId, input.callerUserId);
      delivery = { svc, userId: caller.userId };
    }
    await pushLogEntry(db, wsId, input.nodeId, sentBack ? `Sent back: ${reply}` : `Reply: ${reply}`, actor);
  }

  const updated = await writeStateTransition(db, wsId, node, to, { reason, actor });
  if (!updated) {
    return fail('CONFLICT', 'The task changed while updating its state.', 'Read it again and retry.', 409);
  }
  if (reply && delivery && updated.channelId) {
    const text = sentBack ? `Sent back from review: ${reply}` : reply;
    // Slots honoured (TODOAP-REQ-24): with a playing runner the task is
    // left stuck and the runner's cycle decides; otherwise it wakes now.
    const agent = assigneeOf(updated);
    await delivery.svc.deliverReply(updated.channelId, delivery.userId, text, {
      workspaceId: wsId,
      nodeId: updated.nodeId,
      agentId: agent?.kind === 'agent' ? agent.id : null,
    });
  }
  // To-do events (todo/events spec — board parity): granular topics for
  // the transitions users subscribe to ("avísame cuando termine"), the
  // generic state_changed for the rest. Fire-and-forget.
  {
    const evActor = actorFromLogActor(actor);
    if (to === 'working') {
      emitFor(wsId, updated, (svc, ws) => emitTaskStarted(svc, ws, updated, from, evActor));
    } else if (to === 'done' || to === 'review') {
      emitFor(wsId, updated, (svc, ws) =>
        emitTaskCompleted(svc, ws, updated, from, to, evActor, outputRefOf(updated)),
      );
    } else if (to === 'blocked') {
      emitFor(wsId, updated, (svc, ws) => emitTaskBlocked(svc, ws, updated, from, reason ?? '', evActor));
    } else {
      emitFor(wsId, updated, (svc, ws) => emitTaskStateChanged(svc, ws, updated, from, to, evActor, { reason: reason ?? undefined }));
    }
  }
  // Reviewer (TODORV, APO-REQ-6): a task WITH an agent reviewer entering
  // review queues a review round for the reviewer's autoplay. Fire-and-forget.
  if (to === 'review') {
    void notifyReviewer(db, wsId, updated);
  }
  if ((to === 'done' || to === 'cancelled') && updated.runner) void closeRunnerSessions(db, wsId, updated);
  // Scheduling trigger (TODOAP-REQ-18): a task back in pending is eligible
  // again; one in review/done frees its runner's slot.
  if (to === 'pending' || to === 'review' || to === 'done') scheduleFor(wsId, updated);
  // TODODEP release (Option A): done/cancelled may unblock dependents —
  // run their assignees' cycles so the waiting tasks start (≤ the 60 s
  // safety net when the trigger races).
  if (to === 'done' || to === 'cancelled') await scheduleDependentsOf(db, wsId, [updated.nodeId]);
  // An unassigned task back in pending may be picked up (TODOAP-REQ-22).
  if (to === 'pending') scheduleUnassigned(wsId, updated);
  // Workflow hook (UTTX-REQ-2): a task a workflow created that enters
  // review or done advances its execution with the task's output. When
  // the output gate rejects it the task was sent back to working: answer
  // with the node as it is now.
  if ((to === 'review' || to === 'done') && (await advanceWorkflowOfTask(db, wsId, updated))) {
    const sentBackNode = await nodes(db).findOne({ workspaceId: wsId, nodeId: updated.nodeId });
    if (sentBackNode) return { node: nodeSummary(sentBackNode), transition: { from, to } };
  }
  return { node: nodeSummary(updated), transition: { from, to } };
}


/** @spec UTT-REQ-3 */
/**
 * Convert a node between task, group and project, keeping its children.
 *   - to group or project: its parent must not be a task (GROUP_IN_TASK /
 *     PROJECT_IN_TASK, UTT-REQ-3), and a task must have no output (state,
 *     reason, progress and tags are dropped); a project starts with an
 *     empty context, and leaving project drops the context;
 *   - to task: it must not contain groups or projects; it starts
 *     `pending` with no tags.
 * Scope: findOne, children check { workspaceId, parentId, kind }, findOneAndUpdate.
 */
export async function setKind(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetKindSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (kindOf(node) === input.kind) return { node: nodeSummary(node) };

  const from = kindOf(node);
  const to = input.kind;
  let updated: TodoNode | null;
  if (to !== 'task') {
    // To a group or a project: neither sits inside a task (UTT-REQ-3).
    if (node.parentId !== null) {
      const parent = await nodes(db).findOne(
        { workspaceId: wsId, nodeId: node.parentId },
        { projection: { _id: 1, kind: 1 } },
      );
      if (parent && kindOf(parent) === 'task') return to === 'project' ? projectInTask() : groupInTask();
    }
    if (from === 'task' && node.output) {
      return fail(
        'HAS_OUTPUT',
        `This task has an output; a ${to} cannot hold one.`,
        'Clear it first with set-output and output null.',
      );
    }
    // A project carries a context; a group does not (UTT-REQ-2).
    updated = await writeNode(db, wsId, input.nodeId, {
      // APO-REQ-8: blockedFrom stays on every node; a container is never blocked.
      $set: { kind: to, completed: false, blockedFrom: null, ...(to === 'project' ? { context: '' } : {}) },
      $unset: [
        ...(from === 'task'
          ? ['state', 'blockedReason', 'progress', 'output', 'plannedFor', 'dayOrder', 'plannedTime', 'assignee', 'assignedAt', 'reviewer', 'reviewedAt', 'dependencies', 'tags']
          : []),
        ...(to === 'group' ? ['context'] : []),
      ],
      log: { text: `Converted to ${to}`, actor: await resolveActor(db, wsId, ctx, body) },
    });
  } else {
    const childContainer = await nodes(db).findOne(
      { workspaceId: wsId, parentId: input.nodeId, kind: { $in: ['group', 'project'] } },
      { projection: { _id: 1, kind: 1 } },
    );
    if (childContainer) return kindOf(childContainer) === 'project' ? projectInTask() : groupInTask();
    updated = await writeNode(db, wsId, input.nodeId, {
      $set: {
        kind: 'task',
        state: 'pending',
        completed: false,
        blockedReason: null,
        blockedFrom: null,
        progress: null,
        output: null,
        tags: [],
      },
      $unset: ['context'],
      log: { text: 'Converted to task', actor: await resolveActor(db, wsId, ctx, body) },
    });
  }
  if (!updated) return nodeNotFound(input.nodeId);
  return { node: nodeSummary(updated) };
}


/** @spec UTT-REQ-1 */
/**
 * Report a task's progress (0–100 integer) or clear it (null → derived
 * from the children again). Allowed in every task state, review and done
 * included (Pablo, 2026-10-24); groups have no progress.
 * Scope: findOne + findOneAndUpdate({ workspaceId, nodeId }).
 */
export async function setProgress(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetProgressSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'progress', kindOf(node));
  const progressActor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    // Reported progress resets the re-wake count (TODOAP-REQ-7).
    $set: { progress: input.progress, autoWakeCount: 0, startFailCount: 0 },
    log: {
      text: input.progress === null ? 'Progress cleared' : `Progress ${input.progress}%`,
      actor: progressActor,
    },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // todo.task_progress (todo/events spec — board parity with task_progress_note).
  emitFor(wsId, updated, (svc, ws) =>
    emitTaskProgress(svc, ws, updated, input.progress, undefined, actorFromLogActor(progressActor)),
  );
  return { node: nodeSummary(updated) };
}


/** @spec UTT-REQ-1 */
/**
 * Set (or clear with null) the data a node starts from. Markdown and form
 * are stored on the node; a file arrives either as base64 `data` or as a
 * `path` inside the workspace volume (the backend reads and uploads it) and
 * is stored as an object storage reference. Groups may hold input.
 * Replacing an existing input that would actually change requires
 * overwrite: true (OUTPUT_EXISTS otherwise) — see requireOverwrite.
 * Scope: findOne + findOneAndUpdate({ workspaceId, nodeId }).
 */
export async function setInput(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetInputSchema, body);
  const node = await nodes(db).findOne(
    { workspaceId: wsId, nodeId: input.nodeId },
    { projection: { _id: 1, input: 1 } },
  );
  if (!node) return nodeNotFound(input.nodeId);
  const normalized = input.input ? normalizeFileIO(input.input) : null;
  if (normalized) requireOverwrite('input', node.input ?? null, normalized, { overwrite: input.overwrite });
  const stored = normalized ? await storeIO(db, ctx, wsId, input.nodeId, 'input', normalized) : null;
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { input: stored },
    log: {
      text: stored ? `Input set · ${describeIO(stored)}` : 'Input cleared',
      actor: await resolveActor(db, wsId, ctx, body),
    },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  return { node: { ...nodeSummary(updated), input: updated.input ?? null } };
}


/** @spec TODOAP-REQ-15 */
/**
 * Deliver (or clear with null) a task's result. Same formats as set-input;
 * groups have no output. Logs "Output delivered · <format>".
 * When the task has an `expectedOutput`, the output must match it
 * (OUTPUT_MISMATCH, TODOAP-REQ-15) — checked before any file is stored. A
 * form is checked on its fields only, never its values: a human fills them
 * in over time (TODOAP-REQ-16).
 * Replacing an existing output that would actually change requires
 * overwrite: true (OUTPUT_EXISTS otherwise) — see requireOverwrite. The
 * incident: a truncated base64 upload fell back to markdown and silently
 * replaced a delivered HTML file (28-oct).
 * Every save stamps `outputUpdatedAt`; the log entry is written only when
 * the output means something new (outputLogEntry, TODOAP-REQ-17), so a
 * human filling a form in does not flood the log.
 * Scope: findOne + findOneAndUpdate({ workspaceId, nodeId }).
 * @spec TODOAP-REQ-17
 */
export async function setOutput(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SetOutputSchema, body);
  const node = await nodes(db).findOne(
    { workspaceId: wsId, nodeId: input.nodeId },
    { projection: { _id: 1, kind: 1, state: 1, output: 1, outputUpdatedAt: 1, expectedOutput: 1 } },
  );
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'output', kindOf(node));
  const normalized = input.output ? normalizeFileIO(input.output) : null;
  if (normalized && node.expectedOutput) {
    const mismatch = outputMismatch(node.expectedOutput, normalized);
    if (mismatch) {
      return fail(
        'OUTPUT_MISMATCH',
        `The output does not match the task's expected output: ${mismatch}.`,
        'Read the expectedOutput with get-node and deliver an output of that shape.',
      );
    }
  }
  if (normalized) {
    requireOverwrite('output', node.output ?? null, normalized, {
      overwrite: input.overwrite,
      state: stateOf(node),
      savedAt: node.outputUpdatedAt ?? null,
    });
  }
  const stored = normalized ? await storeIO(db, ctx, wsId, input.nodeId, 'output', normalized) : null;
  const outputLog = outputLogEntry(node.output ?? null, stored, stateOf(node));
  const outputActor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { output: stored, outputUpdatedAt: Date.now() },
    log: outputLog ? { text: outputLog, actor: outputActor } : undefined,
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // todo.task_output_delivered (todo/events spec — the to-do list's own
  // event; a completed board task has no output concept).
  if (stored) {
    emitFor(wsId, updated, (svc, ws) => {
      const ref = outputRefOf(updated);
      emitTaskOutputDelivered(svc, ws, updated, { format: ref?.format ?? stored.format, name: ref?.name, url: ref?.url }, actorFromLogActor(outputActor));
    });
  }
  return { node: { ...nodeSummary(updated), output: updated.output ?? null } };
}


/** @spec UTT-REQ-1 */
/**
 * Tick/untick the index-th (0-based) markdown checkbox (`- [ ]` / `- [x]`)
 * of the node's instructions, ignoring fenced code blocks.
 * Scope: findOne + findOneAndUpdate({ workspaceId, nodeId, instructions guard }).
 */
export async function toggleInstructionItem(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(ToggleInstructionItemSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  const toggled = toggleChecklistItem(node.instructions ?? '', input.index);
  if (!toggled) {
    return fail(
      'ITEM_NOT_FOUND',
      `The instructions have no checklist item #${input.index}.`,
      'Items are the "- [ ]" / "- [x]" lines, counted from 0.',
    );
  }
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { instructions: toggled.markdown },
    guard: { instructions: node.instructions },
  });
  if (!updated) {
    return fail('CONFLICT', 'The instructions changed while updating them.', 'Read the node again and retry.', 409);
  }
  return {
    node: {
      nodeId: updated.nodeId,
      parentId: updated.parentId,
      instructions: updated.instructions,
      updatedAt: updated.updatedAt,
    },
    item: { index: input.index, checked: toggled.checked, text: toggled.text },
  };
}


/** @spec TODOAP-REQ-18 */
/**
 * Assign a task to an agent or a person of its workspace, or unassign it
 * (`assignee: null`). Stores `assignedAt` (the autoplay queue order) and
 * runs the agent's scheduling cycle (TODOAP-REQ-18), and logs "Assigned to <name>" / "Unassigned".
 * Re-assigning to the same assignee is a no-op. Groups: NOT_A_TASK.
 * Scope: findOne / findOneAndUpdate({ workspaceId, nodeId }); the
 * assignee is checked against this workspace (resolveAssignee).
 */
export async function assignNode(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(AssignNodeSchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'assignee', kindOf(node));
  const current = assigneeOf(node);
  const next = input.assignee;
  if (!next) {
    if (!current) return { node: nodeSummary(node) };
    const unassignActor = await resolveActor(db, wsId, ctx, body);
    const updated = await writeNode(db, wsId, input.nodeId, {
      $set: { assignee: null, assignedAt: null },
      log: { text: 'Unassigned', actor: unassignActor },
    });
    if (!updated) return nodeNotFound(input.nodeId);
    // todo.task_unassigned (todo/events spec — board parity with task_assigned).
    emitFor(wsId, updated, (svc, ws) =>
      emitTaskUnassigned(svc, ws, updated, current.id, actorFromLogActor(unassignActor)),
    );
    // Scheduling trigger (TODOAP-REQ-22): runners picking up unassigned tasks.
    scheduleUnassigned(wsId, updated);
    return { node: nodeSummary(updated) };
  }
  if (current && current.kind === next.kind && current.id === next.id) return { node: nodeSummary(node) };
  const name = await resolveAssignee(db, wsId, next);
  const assignActor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { assignee: { kind: next.kind, id: next.id }, assignedAt: Date.now() },
    log: { text: assignedLog(name), actor: assignActor },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // todo.task_assigned (todo/events spec — board parity with task_assigned).
  emitFor(wsId, updated, (svc, ws) =>
    emitTaskAssigned(svc, ws, updated, actorFromLogActor(assignActor)),
  );
  // Scheduling trigger (TODOAP-REQ-18): the new agent may pick it up.
  scheduleFor(wsId, updated);
  return { node: nodeSummary(updated) };
}


/** @spec UTT-REQ-1 */
/**
 * Make a task wait on another task of the same workspace: `nodeId` is not
 * started by the autoplay while `blockerNodeId` is unresolved, and the
 * day/tree rows show it with the waiting semáforo. A dependency releases
 * when the blocker reaches done or cancelled (review does NOT — board
 * parity). Groups can neither wait nor block (NOT_A_TASK); the blocker
 * must be a task of this workspace (NOT_FOUND — another workspace's node
 * is not revealed); cycles — self, direct or transitive — are rejected
 * with CIRCULAR_DEPENDENCY. Adding an existing dependency is a no-op
 * (added: false). Logs "Depends on <title>" and emits todo.dependency_added.
 * Scope: findOne × 2 + the reachability walk { workspaceId, nodeId }.
 * @spec UTT-REQ-1
 */
export async function addDependency(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(AddDependencySchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'dependencies', kindOf(node));
  const blocker = await nodes(db).findOne(
    { workspaceId: wsId, nodeId: input.blockerNodeId },
    { projection: { _id: 0, nodeId: 1, text: 1, kind: 1, state: 1, completed: 1 } },
  );
  if (!blocker) {
    return notFound(
      `Node "${input.blockerNodeId}" not found.`,
      'The blocker must be a task of the same workspace. Get valid IDs with get-tree or search-nodes.',
    );
  }
  if (isContainer(blocker)) {
    return fail(
      'NOT_A_TASK',
      `Node "${input.blockerNodeId}" is a ${kindOf(blocker)}; a ${kindOf(blocker)} cannot block a task.`,
      'Use a task node as the blocker.',
    );
  }
  const deps = dependenciesOf(node);
  const ref = () => ({ nodeId: blocker.nodeId, text: blocker.text, state: stateOf(blocker) });
  if (deps.includes(input.blockerNodeId)) {
    return { node: nodeSummary(node), dependency: ref(), added: false as const };
  }
  if (await wouldCreateCycle(db, wsId, input.nodeId, input.blockerNodeId)) {
    return fail(
      'CIRCULAR_DEPENDENCY',
      `Making "${node.text}" wait on "${blocker.text}" would create a circular dependency: "${blocker.text}" already depends (directly or transitively) on "${node.text}".`,
      'Remove the dependency that points back the other way first, or pick a different blocker.',
    );
  }
  const actor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { dependencies: [...deps, input.blockerNodeId] },
    log: { text: `Depends on ${blocker.text}`, actor },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // todo.dependency_added (todo/events spec — board parity).
  emitFor(wsId, updated, (svc, ws) =>
    emitTaskDependencyAdded(svc, ws, updated, ref(), actorFromLogActor(actor)),
  );
  return { node: nodeSummary(updated), dependency: ref(), added: true as const };
}


/** @spec UTT-REQ-1 */
/**
 * Remove a dependency: `nodeId` stops waiting on `blockerNodeId`.
 * Removing one that is not there is a no-op (removed: false). Logs
 * "Dependency removed: <title>", emits todo.dependency_removed and runs
 * the scheduling triggers — the task may be eligible now (like set-state
 * into pending). Groups have no dependencies (NOT_A_TASK).
 * Scope: findOne × 2 + findOneAndUpdate({ workspaceId, nodeId }).
 */
export async function removeDependency(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(RemoveDependencySchema, body);
  const node = await nodes(db).findOne({ workspaceId: wsId, nodeId: input.nodeId });
  if (!node) return nodeNotFound(input.nodeId);
  if (isContainer(node)) return notATask(input.nodeId, 'dependencies', kindOf(node));
  const deps = dependenciesOf(node);
  if (!deps.includes(input.blockerNodeId)) {
    return { node: nodeSummary(node), dependency: null, removed: false as const };
  }
  const blocker = await nodes(db).findOne(
    { workspaceId: wsId, nodeId: input.blockerNodeId },
    { projection: { _id: 0, nodeId: 1, text: 1, kind: 1, state: 1, completed: 1 } },
  );
  const blockerText = blocker?.text ?? input.blockerNodeId;
  const removedRef = {
    nodeId: input.blockerNodeId,
    text: blockerText,
    state: blocker ? stateOf(blocker) : null,
  };
  const actor = await resolveActor(db, wsId, ctx, body);
  const updated = await writeNode(db, wsId, input.nodeId, {
    $set: { dependencies: deps.filter((id) => id !== input.blockerNodeId) },
    log: { text: `Dependency removed: ${blockerText}`, actor },
  });
  if (!updated) return nodeNotFound(input.nodeId);
  // todo.dependency_removed (todo/events spec).
  emitFor(wsId, updated, (svc, ws) =>
    emitTaskDependencyRemoved(svc, ws, updated, removedRef, actorFromLogActor(actor)),
  );
  // Scheduling trigger: the task may be eligible now.
  scheduleFor(wsId, updated);
  scheduleUnassigned(wsId, updated);
  return { node: nodeSummary(updated), dependency: removedRef, removed: true as const };
}


/**
 * Public link to a task's markdown or file io: { shareId, publicUrl } —
 * the caller's existing share of that node + io, else a new one. A form
 * or missing io: INVALID_STATE (409). owner/admin/write only.
 * Logic in handlers/domains/todo-share.
 * @spec TODOOV-REQ-4
 */
export async function shareIoAction(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(IoShareSchema, body);
  const userId = await requireShareWriter(db, wsId, input.callerUserId);
  return shareIo(db, wsId, userId, { nodeId: input.nodeId, io: input.io });
}


/**
 * Revoke a task io share: { ok: true }. Only its owner (FORBIDDEN);
 * owner/admin/write only.
 * @spec TODOOV-REQ-4
 */
export async function unshareIoAction(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  const input = validateInput(UnshareIoSchema, body);
  const userId = await requireShareWriter(db, wsId, input.callerUserId);
  return unshareIo(db, wsId, userId, { shareId: input.shareId });
}


/** @spec UTT-REQ-1 */
/**
 * Subscribe the calling conversation (or an explicit channelId) to this
 * workspace's to-do events (todo/events spec — board parity with
 * subscribe_to_board). Upsert: a second subscribe for the same
 * (workspace, channel) REPLACES the previous filter (same subscriptionId).
 * The channel must belong to the workspace's tree owner/member path: the
 * caller must be an owner/member of the workspace (requireCaller) and the
 * channel must exist. Returns { subscription, created }.
 */
export async function subscribeToTodo(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(SubscribeSchema, body);
  const svc = subscriptions();
  if (!svc) return fail('UNAVAILABLE', 'To-do event subscriptions are not available.', undefined, 503);

  // The conversation that receives the events: the explicit channelId, or
  // the calling agent's channel. One of the two must be present.
  const channelId = input.channelId ?? input.callerChannelId;
  if (!channelId) {
    return fail(
      'INVALID_INPUT',
      'A channelId is required to subscribe.',
      'Pass channelId, or call this from an agent conversation (its channel is used).',
    );
  }
  // The channel must exist (and the caller must be a workspace member —
  // requireCaller below). Board parity: events are delivered INTO this
  // channel and can wake its agent.
  const channel = await collection(db, COLLECTIONS.channels).findOne(
    { channelId },
    { projection: { _id: 1, workspaceId: 1, agentId: 1 } },
  );
  if (!channel) {
    return notFound(
      `Channel not found: ${channelId}`,
      'The channelId does not exist. An agent conversation channel is the usual target.',
    );
  }

  // Caller must be a member of the workspace (any role — a read member may
  // subscribe, mirroring the board where any workspace member can).
  const caller = await requireCaller(db, wsId, input.callerUserId ?? ctx.userId);
  const agentId = input.callerAgentId ?? (typeof channel.agentId === 'string' ? channel.agentId : undefined) ?? caller.userId;

  const { subscription, created } = await svc.subscribeWithStatus(wsId, channelId, agentId, input.filter ?? {});
  return {
    subscription: {
      subscriptionId: subscription.subscriptionId,
      workspaceId: subscription.workspaceId,
      channelId: subscription.channelId,
      agentId: subscription.agentId,
      filter: subscription.filter,
      createdAt: subscription.createdAt,
      updatedAt: subscription.updatedAt,
    },
    created,
    message: created
      ? `Subscribed to the to-do events of this workspace. Events that pass the filter are delivered to this conversation (and wake its agent unless wakeUpOn narrows it).`
      : `Updated the existing subscription — the previous filter was REPLACED by this one (same subscription, same conversation).`,
  };
}


/** @spec UTT-REQ-1 */
/**
 * Cancel the calling conversation's (or an explicit channelId's)
 * subscription to this workspace's to-do events. Idempotent: a missing
 * subscription returns { unsubscribed: true } unchanged.
 */
export async function unsubscribeFromTodo(ctx: McaActionCtx, db: Db, body: Record<string, unknown>) {
  const { wsId } = await requireTenant(db, ctx);
  await ensureTodoIndexes(db);
  const input = validateInput(UnsubscribeSchema, body);
  const svc = subscriptions();
  if (!svc) return fail('UNAVAILABLE', 'To-do event subscriptions are not available.', undefined, 503);
  const channelId = input.channelId ?? input.callerChannelId;
  if (!channelId) {
    return fail(
      'INVALID_INPUT',
      'A channelId is required to unsubscribe.',
      'Pass channelId, or call this from an agent conversation (its channel is used).',
    );
  }
  const deleted = await svc.unsubscribe(wsId, channelId);
  return { unsubscribed: true as const, channelId, deleted };
}


/** @spec UTT-REQ-1 */
export function registerWriteActions(registry: TodoActionRegistry): void {
  registry.register('add-node', addNode);
  registry.register('update-node', updateNode);
  registry.register('toggle-complete', toggleComplete);
  registry.register('toggle-collapse', toggleCollapse);
  registry.register('move-node', moveNode);
  registry.register('delete-node', deleteNode);
  registry.register('set-archived', setArchived);
  registry.register('archive-finished', archiveFinished);
  registry.register('add-log-entry', addLogEntry);
  registry.register('set-state', setState);
  registry.register('set-kind', setKind);
  registry.register('set-progress', setProgress);
  registry.register('set-input', setInput);
  registry.register('set-output', setOutput);
  registry.register('toggle-instruction-item', toggleInstructionItem);
  registry.register('assign-node', assignNode);
  registry.register('add-dependency', addDependency);
  registry.register('remove-dependency', removeDependency);
  registry.register('share-io', shareIoAction);
  registry.register('unshare-io', unshareIoAction);
  registry.register('subscribe-to-todo', subscribeToTodo);
  registry.register('unsubscribe-from-todo', unsubscribeFromTodo);
}
