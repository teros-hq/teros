/**
 * Reads of autoplay state: global play, runners, active slots, scope, and
 * whether a task sits under an archived ancestor.
 *
 * @spec TODOAP-REQ-1
 * @spec TODOAP-REQ-2
 * @spec TODOAP-REQ-30
 * @spec TODOAP-REQ-37
 */

import type { TodoAutoplayRunner, TodoAutoplayService, TodoRunnerView } from '../todo-autoplay-service';
import { TASK_KINDS_FILTER, type TodoNode } from '../../mca-actions/todo';
import { COLLECTIONS, collection } from '../../db';
import { buildAvatarUrl } from '../../lib/avatar-url';
import { agentTasks, reviewedBy } from './policy';

/** Path separator of `scopePath`. @spec TODOAP-REQ-22 */
const PATH_SEPARATOR = ' › ';

/**
 * The workspace's global autoplay state. A missing doc means `playing` —
 * the default, so workspaces that never touched the global control behave
 * exactly as before. Only a deliberate pause writes the doc; resuming
 * deletes it.
 * @spec TODOAP-REQ-30
 */
export async function getGlobalPlay(self: TodoAutoplayService, workspaceId: string): Promise<boolean> {
  const doc = await self.state().findOne(
    { workspaceId },
    { projection: { _id: 0, playing: 1 } },
  );
  return doc?.playing !== false;
}


/**
 * How many todo tasks of the workspace have a live turn (`running` true) —
 * the STOP button's visibility condition (TODOAP-REQ-31: visible only when
 * something is in flight).
 * @spec TODOAP-REQ-31
 */
export async function runningCount(self: TodoAutoplayService, workspaceId: string): Promise<number> {
  return self.nodes().countDocuments({ workspaceId, kind: TASK_KINDS_FILTER, running: true });
}


/** @spec TODOAP-REQ-1 */
export async function getRunner(self: TodoAutoplayService, workspaceId: string, agentId: string): Promise<TodoAutoplayRunner | null> {
  return self.runners().findOne({ workspaceId, agentId });
}


/**
 * Count of the agent's tasks in the workspace with `running = true`, plus
 * the review conversations of the tasks it reviews with a turn running
 * (APO-REQ-6: a review turn holds a slot like a task turn).
 * @spec APO-REQ-6
 */
export async function countActive(self: TodoAutoplayService, workspaceId: string, agentId: string): Promise<number> {
  const running =
    (await self.nodes().countDocuments({ ...agentTasks(workspaceId, agentId), running: true })) +
    (await self.countReviewing(workspaceId, agentId));
  const runners = self.agentRunners;
  if (!runners) return running;
  const between = await self.nodes()
    .find({ ...agentTasks(workspaceId, agentId), state: 'working', running: { $ne: true } })
    .project<{ nodeId: string }>({ _id: 0, nodeId: 1 })
    .toArray();
  return running + between.filter((n) => runners.holds(workspaceId, n.nodeId)).length;
}


/**
 * The review conversations of the agent's reviewed tasks with a turn
 * running — looked up on the conversations themselves (`channels.running`),
 * since the task's own `running` flag follows its work conversation.
 * @spec APO-REQ-6
 */
export async function countReviewing(self: TodoAutoplayService, workspaceId: string, agentId: string): Promise<number> {
  const reviewed = await self.nodes()
    .find({ ...reviewedBy(workspaceId, agentId), reviewChannelId: { $type: 'string' } })
    .project<{ reviewChannelId: string }>({ _id: 0, reviewChannelId: 1 })
    .toArray();
  if (reviewed.length === 0) return 0;
  return collection(self.db, COLLECTIONS.channels).countDocuments({
    channelId: { $in: reviewed.map((n) => n.reviewChannelId) },
    agentId,
    running: true,
  });
}


/**
 * A runner as get-autoplay answers it: name, avatar, slots, and scope.
 * @spec TODOAP-REQ-2
 */
export async function toView(self: TodoAutoplayService, rel: TodoAutoplayRunner): Promise<TodoRunnerView> {
  const agent = await collection(self.db, COLLECTIONS.agents).findOne(
    { agentId: rel.agentId },
    { projection: { name: 1, fullName: 1, avatarUrl: 1, coreId: 1 } },
  );
  // Same resolution as the workspace member list (TODOAP-REQ-2): the agent's
  // own avatar, else its core's, made absolute by buildAvatarUrl.
  let avatar = (agent?.avatarUrl as string | undefined) || undefined;
  if (!avatar && typeof agent?.coreId === 'string') {
    const core = await self.db
      .collection('agent_cores')
      .findOne({ coreId: agent.coreId }, { projection: { avatarUrl: 1 } });
    avatar = (core?.avatarUrl as string | undefined) || undefined;
  }
  return {
    agentId: rel.agentId,
    name: (agent?.name as string) || (agent?.fullName as string) || rel.agentId,
    avatarUrl: buildAvatarUrl(avatar) ?? null,
    slots: rel.slots,
    playEnabled: rel.playEnabled,
    activeSlots: await self.countActive(rel.workspaceId, rel.agentId),
    ...(await self.scopeOf(rel)),
    pickUnplanned: rel.pickUnplanned,
  };
}


/**
 * The scope fields of a runner view: the scope group's path (its ancestors'
 * titles and its own, joined by ` › `), or `scopeMissing` when the group no
 * longer exists or is no longer a group.
 * @spec TODOAP-REQ-22
 */
export async function scopeOf(self: TodoAutoplayService, 
    rel: TodoAutoplayRunner): Promise<Pick<TodoRunnerView, 'scopeNodeId' | 'scopePath' | 'pickUnassigned' | 'scopeMissing'>> {
  const scopeNodeId = rel.scopeNodeId ?? null;
  const pickUnassigned = rel.pickUnassigned === true;
  if (scopeNodeId === null) return { scopeNodeId, scopePath: null, pickUnassigned, scopeMissing: false };
  const scope = await self.scopeGroup(rel.workspaceId, scopeNodeId);
  if (!scope) return { scopeNodeId, scopePath: null, pickUnassigned, scopeMissing: true };
  const path = [...(await self.pathOf(rel.workspaceId, scope)), scope.text];
  return { scopeNodeId, scopePath: path.join(PATH_SEPARATOR), pickUnassigned, scopeMissing: false };
}


/**
 * The node `nodeId` of the workspace when it is a group, else null.
 * @spec TODOAP-REQ-22
 */
export async function scopeGroup(self: TodoAutoplayService, workspaceId: string, nodeId: string): Promise<TodoNode | null> {
  return self.nodes().findOne({ workspaceId, nodeId, kind: 'group' });
}


/**
 * The workspace's runners, oldest first (get-autoplay).
 * @spec TODOAP-REQ-2
 */
export async function listRunners(self: TodoAutoplayService, workspaceId: string): Promise<TodoRunnerView[]> {
  const rels = await self.runners().find({ workspaceId }).sort({ createdAt: 1 }).toArray();
  return Promise.all(rels.map((rel) => self.toView(rel)));
}


/**
 * Ancestor titles of a node, root first. One query per ancestor.
 * @spec TODOAP-REQ-6
 */
export async function pathOf(self: TodoAutoplayService, workspaceId: string, node: TodoNode): Promise<string[]> {
  const path: string[] = [];
  const seen = new Set<string>();
  let parentId = node.parentId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = await self.nodes().findOne(
      { workspaceId, nodeId: parentId },
      { projection: { _id: 0, text: 1, parentId: 1 } },
    );
    if (!parent) break;
    path.unshift(parent.text);
    parentId = parent.parentId;
  }
  return path;
}


/**
 * The given tasks of one workspace minus the archived ones: a task is
 * archived when it or any of its ancestors (group or project) has
 * `archived` true — a project archives as a whole and what is below it does
 * not carry the flag. The ancestors are read level by level (one query per
 * level of the tree, whatever the number of tasks).
 * @spec TODOAP-REQ-37
 */
export async function _withoutArchived<N extends Pick<TodoNode, 'nodeId' | 'parentId' | 'archived'>>(self: TodoAutoplayService, 
    workspaceId: string,
    found: N[]): Promise<N[]> {
  const live = found.filter((n) => n.archived !== true);
  if (live.length === 0) return live;
  // nodeId → the ancestor's own parent and archived flag (null: no such node).
  const seen = new Map<string, { parentId: string | null; archived: boolean } | null>();
  let level = new Set(live.map((n) => n.parentId).filter((id): id is string => typeof id === 'string'));
  while (level.size > 0) {
    const ids = [...level].filter((id) => !seen.has(id));
    if (ids.length === 0) break;
    const rows = await self.nodes()
      .find({ workspaceId, nodeId: { $in: ids } })
      .project<Pick<TodoNode, 'nodeId' | 'parentId' | 'archived'>>({ _id: 0, nodeId: 1, parentId: 1, archived: 1 })
      .toArray();
    for (const id of ids) seen.set(id, null);
    level = new Set();
    for (const row of rows) {
      seen.set(row.nodeId, { parentId: row.parentId ?? null, archived: row.archived === true });
      // An archived ancestor settles the answer: nothing above it matters.
      if (row.archived !== true && typeof row.parentId === 'string') level.add(row.parentId);
    }
  }
  return live.filter((n) => {
    const walked = new Set<string>();
    let id = n.parentId ?? null;
    while (typeof id === 'string' && !walked.has(id)) {
      walked.add(id);
      const ancestor = seen.get(id);
      if (!ancestor) return true;
      if (ancestor.archived) return false;
      id = ancestor.parentId;
    }
    return true;
  });
}

