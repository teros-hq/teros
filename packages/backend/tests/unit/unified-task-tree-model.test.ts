/**
 * Unified task tree — the model (docs/specs/tasks/20261126_unified-task-tree.md):
 * the `project` kind and where it may be (UTT-REQ-2, UTT-REQ-3), the project
 * of a node (UTT-REQ-4), project context reaching conversations (UTT-REQ-5)
 * and tags (UTT-REQ-6).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db), through the todo
 * actions exactly as the thin client calls them.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import '../../src/mca-actions';
import { projectContextForChannel, todoCapability } from '../../src/mca-actions/todo';
import { buildTodoInitialMessage } from '../../src/services/todo-autoplay-service';
import { ModelService } from '../../src/services/model-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_model_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_utt_model_1';
const OTHER_WS = 'ws_utt_model_2';
const APP = 'app_utt_model_1';
const USER = 'user_utt_model_owner';

let client: MongoClient;
let db: Db;

const ctx = { mcaId: MCA_ID, appId: APP };

type Any = any;

async function call(action: string, body: Record<string, unknown> = {}): Promise<Any> {
  return todoCapability.actions[action](ctx, db, body);
}

async function failure(action: string, body: Record<string, unknown> = {}): Promise<Any> {
  try {
    await call(action, body);
  } catch (err) {
    return err;
  }
  throw new Error(`${action} was expected to fail`);
}

async function add(body: Record<string, unknown>): Promise<Any> {
  return (await call('add-node', body)).node;
}

async function raw(nodeId: string): Promise<Any> {
  return db.collection('todo_nodes').findOne({ nodeId }, { projection: { _id: 0 } });
}

/** Every node of a get-tree answer, flattened. */
function flatten(tree: Any[]): Any[] {
  return tree.flatMap((n) => [n, ...flatten(n.children ?? [])]);
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  for (const col of ['todo_nodes', 'apps', 'channels', 'workspaces', 'agents', 'agent_cores', 'models']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('apps').insertOne({ appId: APP, mcaId: MCA_ID, ownerId: WS });
  await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: USER, name: 'WS', status: 'active' });
});

describe('unified task tree — the project kind', () => {
  it('[UTT-AC-2] a node is created with kind project, name, description and context; a state, an assignee or a planned day on it is refused', async () => {
    const res = await call('add-node', {
      kind: 'project',
      text: 'Atlas',
      description: 'The Atlas launch',
      context: 'Atlas ships in March. The repo is teros-hq/atlas.',
    });
    expect(res.node.kind).toBe('project');
    expect(res.node.text).toBe('Atlas');
    expect(res.node.description).toBe('The Atlas launch');
    expect(res.node.context).toBe('Atlas ships in March. The repo is teros-hq/atlas.');
    expect(res.node.state).toBeNull();

    const stored = await raw(res.node.nodeId);
    expect(stored.kind).toBe('project');
    expect(stored.context).toBe('Atlas ships in March. The repo is teros-hq/atlas.');
    expect(stored.state).toBeUndefined();
    expect(stored.assignee).toBeUndefined();

    const read = (await call('get-node', { nodeId: res.node.nodeId })).node;
    expect(read.kind).toBe('project');
    expect(read.context).toBe('Atlas ships in March. The repo is teros-hq/atlas.');
    expect(read.state).toBeNull();

    // No state, at creation or later.
    expect((await failure('add-node', { kind: 'project', text: 'P', state: 'pending' })).code).toBe('INVALID_INPUT');
    expect((await failure('set-state', { nodeId: res.node.nodeId, state: 'pending' })).code).toBe('NOT_A_TASK');
    // No assignee, no reviewer.
    expect(
      (await failure('assign-node', { nodeId: res.node.nodeId, assignee: { kind: 'user', id: USER } })).code,
    ).toBe('NOT_A_TASK');
    expect(
      (await failure('set-reviewer', { nodeId: res.node.nodeId, reviewer: { kind: 'user', id: USER } })).code,
    ).toBe('NOT_A_TASK');
    // No planned day, no output, no progress of its own.
    expect((await failure('plan-node', { nodeId: res.node.nodeId, day: '2026-12-01' })).code).toBe('NOT_A_TASK');
    expect(
      (await failure('set-output', { nodeId: res.node.nodeId, output: { format: 'markdown', markdown: 'x' } })).code,
    ).toBe('NOT_A_TASK');
    expect((await failure('set-progress', { nodeId: res.node.nodeId, progress: 50 })).code).toBe('NOT_A_TASK');
    const untouched = await raw(res.node.nodeId);
    expect(untouched.state).toBeUndefined();
    expect(untouched.assignee).toBeUndefined();
    expect(untouched.plannedFor).toBeUndefined();
  });

  it('[UTT-AC-2] a project updates its name, description and context, derives its progress from the tasks below it, and archives and restores like any node', async () => {
    const project = await add({ kind: 'project', text: 'Atlas', context: 'v1' });
    const updated = (
      await call('update-node', { nodeId: project.nodeId, text: 'Atlas 2', description: 'New', context: 'v2' })
    ).node;
    expect(updated.text).toBe('Atlas 2');
    expect(updated.description).toBe('New');
    expect(updated.context).toBe('v2');

    // Only a project has a context.
    const group = await add({ kind: 'group', text: 'G' });
    const task = await add({ text: 'T', state: 'pending' });
    expect((await failure('update-node', { nodeId: group.nodeId, context: 'x' })).code).toBe('NOT_A_PROJECT');
    expect((await failure('update-node', { nodeId: task.nodeId, context: 'x' })).code).toBe('NOT_A_PROJECT');
    expect((await failure('add-node', { text: 'T2', context: 'x' })).code).toBe('INVALID_INPUT');

    // Progress is derived from the tasks below.
    const a = await add({ text: 'A', state: 'pending', parentId: project.nodeId });
    await add({ text: 'B', state: 'pending', parentId: project.nodeId });
    await call('set-state', { nodeId: a.nodeId, state: 'done' });
    expect((await call('get-node', { nodeId: project.nodeId })).node.progress).toBe(50);

    // Archive and restore.
    const empty = await add({ kind: 'project', text: 'Empty' });
    expect((await call('set-archived', { nodeId: empty.nodeId, archived: true })).node.archived).toBe(true);
    expect((await call('set-archived', { nodeId: empty.nodeId, archived: false })).node.archived).toBe(false);
  });

  it('[UTT-AC-3] a project is accepted at the root, under a group and under another project; under a task it is refused on create, on move and on set-kind', async () => {
    const atRoot = await add({ kind: 'project', text: 'Root project' });
    expect(atRoot.parentId).toBeNull();
    const group = await add({ kind: 'group', text: 'Group' });
    const inGroup = await add({ kind: 'project', text: 'In group', parentId: group.nodeId });
    expect(inGroup.parentId).toBe(group.nodeId);
    const inProject = await add({ kind: 'project', text: 'In project', parentId: atRoot.nodeId });
    expect(inProject.parentId).toBe(atRoot.nodeId);
    const deep = await add({ kind: 'project', text: 'Deep', parentId: inProject.nodeId });
    expect(deep.parentId).toBe(inProject.nodeId);
    // A project holds projects, groups and tasks.
    expect((await add({ kind: 'group', text: 'G in P', parentId: atRoot.nodeId })).parentId).toBe(atRoot.nodeId);
    const task = await add({ text: 'Task', state: 'pending', parentId: atRoot.nodeId });
    expect(task.parentId).toBe(atRoot.nodeId);

    // Creating a project under a task.
    const created = await failure('add-node', { kind: 'project', text: 'Bad', parentId: task.nodeId });
    expect(created.code).toBe('PROJECT_IN_TASK');
    // Moving one into a task.
    const moved = await failure('move-node', { nodeId: inGroup.nodeId, newParentId: task.nodeId });
    expect(moved.code).toBe('PROJECT_IN_TASK');
    expect((await raw(inGroup.nodeId)).parentId).toBe(group.nodeId);
    // Changing a group inside a task to project (a group can only sit inside
    // a task through a direct write; the kind change is refused all the same).
    const now = Date.now();
    await db.collection('todo_nodes').insertOne({
      workspaceId: WS, nodeId: 'tn_group_in_task', parentId: task.nodeId, kind: 'group', text: 'Stray group',
      description: '', instructions: '', completed: false, collapsed: false, position: 0, log: [], createdAt: now, updatedAt: now,
    });
    const converted = await failure('set-kind', { nodeId: 'tn_group_in_task', kind: 'project' });
    expect(converted.code).toBe('PROJECT_IN_TASK');
    expect((await raw('tn_group_in_task')).kind).toBe('group');
    // And so is changing a subtask to project.
    const sub = await add({ text: 'Sub', state: 'pending', parentId: task.nodeId });
    expect((await failure('set-kind', { nodeId: sub.nodeId, kind: 'project' })).code).toBe('PROJECT_IN_TASK');

    // Outside a task the conversions work both ways.
    const g2 = await add({ kind: 'group', text: 'Becomes project' });
    expect((await call('set-kind', { nodeId: g2.nodeId, kind: 'project' })).node.kind).toBe('project');
    expect((await raw(g2.nodeId)).context).toBe('');
    expect((await call('set-kind', { nodeId: g2.nodeId, kind: 'group' })).node.kind).toBe('group');
    // A node that holds a project cannot become a task.
    expect((await failure('set-kind', { nodeId: atRoot.nodeId, kind: 'task' })).code).toBe('PROJECT_IN_TASK');
  });

  it('[UTT-AC-4] a task three levels below a project reports it; inside a nested project it reports the inner one; outside any project it reports none', async () => {
    const outer = await add({ kind: 'project', text: 'Outer' });
    const group = await add({ kind: 'group', text: 'Group', parentId: outer.nodeId });
    const parentTask = await add({ text: 'Parent task', state: 'pending', parentId: group.nodeId });
    const deepTask = await add({ text: 'Deep task', state: 'pending', parentId: parentTask.nodeId });
    const inner = await add({ kind: 'project', text: 'Inner', parentId: outer.nodeId });
    const innerTask = await add({ text: 'Inner task', state: 'pending', parentId: inner.nodeId });
    const loose = await add({ text: 'Loose task', state: 'pending' });

    // get-node
    expect((await call('get-node', { nodeId: deepTask.nodeId })).node.project).toEqual({ nodeId: outer.nodeId, name: 'Outer' });
    expect((await call('get-node', { nodeId: innerTask.nodeId })).node.project).toEqual({ nodeId: inner.nodeId, name: 'Inner' });
    expect((await call('get-node', { nodeId: loose.nodeId })).node.project).toBeNull();
    // A project inside a project reports the outer one; a root project none.
    expect((await call('get-node', { nodeId: inner.nodeId })).node.project).toEqual({ nodeId: outer.nodeId, name: 'Outer' });
    expect((await call('get-node', { nodeId: outer.nodeId })).node.project).toBeNull();

    // get-tree
    const all = flatten((await call('get-tree')).tree);
    const byId = new Map(all.map((n) => [n.nodeId, n]));
    expect(byId.get(deepTask.nodeId).project).toEqual({ nodeId: outer.nodeId, name: 'Outer' });
    expect(byId.get(innerTask.nodeId).project).toEqual({ nodeId: inner.nodeId, name: 'Inner' });
    expect(byId.get(loose.nodeId).project).toBeNull();
    // A subtree read still reports the project above its root.
    const sub = flatten((await call('get-tree', { nodeId: parentTask.nodeId })).tree);
    expect(sub.find((n) => n.nodeId === deepTask.nodeId).project).toEqual({ nodeId: outer.nodeId, name: 'Outer' });

    // search-nodes and get-day
    const found = (await call('search-nodes', { query: 'task' })).results;
    expect(found.find((r: Any) => r.nodeId === deepTask.nodeId).project).toEqual({ nodeId: outer.nodeId, name: 'Outer' });
    expect(found.find((r: Any) => r.nodeId === loose.nodeId).project).toBeNull();
    const day = await call('get-day', { day: '2026-12-01', today: '2026-12-01' });
    expect(day.unplanned.find((t: Any) => t.nodeId === innerTask.nodeId).project).toEqual({ nodeId: inner.nodeId, name: 'Inner' });
    expect(day.unplanned.find((t: Any) => t.nodeId === loose.nodeId).project).toBeNull();
  });
});

describe('unified task tree — project context reaches the agent', () => {
  const AGENT = 'agent_utt_model_1';

  async function seedAgent(): Promise<void> {
    await db.collection('models').insertOne({
      modelId: 'model_utt',
      provider: 'anthropic',
      modelString: 'claude-3-5-sonnet-20241022',
      status: 'active',
      defaults: { temperature: 0.7, maxTokens: 4096 },
      capabilities: { streaming: true, tools: true, vision: false, thinking: false },
      context: { maxTokens: 200_000 },
    });
    await db.collection('agent_cores').insertOne({ coreId: 'core_utt', modelId: 'model_utt', systemPrompt: 'CORE.', status: 'active' });
    await db.collection('agents').insertOne({
      agentId: AGENT, coreId: 'core_utt', workspaceId: WS, name: 'Iria', fullName: 'Iria Devon', role: 'AI Assistant', status: 'active',
    });
  }

  it('[UTT-AC-5] the prompt of a conversation linked to a project contains its context, and so does the prompt of a conversation started for a task of that project', async () => {
    await seedAgent();
    const project = await add({ kind: 'project', text: 'Atlas', context: 'Atlas context: ship in March.' });
    const group = await add({ kind: 'group', text: 'Phase 1', parentId: project.nodeId });
    const task = await add({ text: 'Write the plan', state: 'pending', parentId: group.nodeId });

    // A conversation linked to the project (the channel's projectId).
    await db.collection('channels').insertOne({ channelId: 'ch_linked', workspaceId: WS, projectId: project.nodeId });
    // A conversation started for a task: the task's channelId, as the
    // autoplay start, start-node and a manual link write it.
    await db.collection('channels').insertOne({ channelId: 'ch_task', workspaceId: WS });
    await db.collection('todo_nodes').updateOne({ workspaceId: WS, nodeId: task.nodeId }, { $set: { channelId: 'ch_task' } });
    // A conversation with neither.
    await db.collection('channels').insertOne({ channelId: 'ch_plain', workspaceId: WS });

    const service = new ModelService(db);
    const linked = await service.getEffectiveAgentConfig(AGENT, 'ch_linked');
    expect(linked?.systemPrompt).toContain('<project name="Atlas">\nAtlas context: ship in March.\n</project>');
    const started = await service.getEffectiveAgentConfig(AGENT, 'ch_task');
    expect(started?.systemPrompt).toContain('<project name="Atlas">\nAtlas context: ship in March.\n</project>');
    const plain = await service.getEffectiveAgentConfig(AGENT, 'ch_plain');
    expect(plain?.systemPrompt).not.toContain('<project');

    // The resolution itself.
    expect(await projectContextForChannel(db, WS, 'ch_linked', project.nodeId)).toEqual({
      name: 'Atlas',
      context: 'Atlas context: ship in March.',
    });
    expect(await projectContextForChannel(db, WS, 'ch_task', null)).toEqual({
      name: 'Atlas',
      context: 'Atlas context: ship in March.',
    });
    expect(await projectContextForChannel(db, WS, 'ch_plain', null)).toBeNull();
    // Workspace sovereignty: another workspace never reads this project.
    expect(await projectContextForChannel(db, OTHER_WS, 'ch_linked', project.nodeId)).toBeNull();
    expect(await projectContextForChannel(db, OTHER_WS, 'ch_task', null)).toBeNull();
  });

  it('[UTT-AC-5] a nested project gives its own context, and the Claude Code runner brief carries the project context', async () => {
    const outer = await add({ kind: 'project', text: 'Outer', context: 'Outer context.' });
    const inner = await add({ kind: 'project', text: 'Inner', context: 'Inner context.', parentId: outer.nodeId });
    const task = await add({ text: 'Inner task', state: 'pending', parentId: inner.nodeId });
    await db.collection('todo_nodes').updateOne({ workspaceId: WS, nodeId: task.nodeId }, { $set: { channelId: 'ch_inner' } });
    expect(await projectContextForChannel(db, WS, 'ch_inner', null)).toEqual({ name: 'Inner', context: 'Inner context.' });

    const node = await raw(task.nodeId);
    const brief = buildTodoInitialMessage(node, { path: ['Outer', 'Inner'], project: { name: 'Inner', context: 'Inner context.' } });
    expect(brief).toContain('## Project: Inner\nInner context.');
    // Without a project the brief has no such section.
    expect(buildTodoInitialMessage(node, { path: [] })).not.toContain('## Project');
  });
});

describe('unified task tree — tags', () => {
  it('[UTT-AC-6] setting the tags " Design ", "design" and "QA" stores design and qa; filtering by any of [design] and by all of [design, qa] returns the task', async () => {
    const project = await add({ kind: 'project', text: 'Atlas' });
    const task = await add({ text: 'Tagged task', state: 'pending', parentId: project.nodeId });
    const other = await add({ text: 'Design-only task', state: 'pending', parentId: project.nodeId, tags: ['Design'] });
    const none = await add({ text: 'Untagged task', state: 'pending' });

    const updated = (await call('update-node', { nodeId: task.nodeId, tags: [' Design ', 'design', 'QA'] })).node;
    expect(updated.tags).toEqual(['design', 'qa']);
    expect((await raw(task.nodeId)).tags).toEqual(['design', 'qa']);
    expect((await raw(other.nodeId)).tags).toEqual(['design']);
    // Every task carries the list, empty when it has none.
    expect((await raw(none.nodeId)).tags).toEqual([]);
    expect((await call('get-node', { nodeId: task.nodeId })).node.tags).toEqual(['design', 'qa']);

    // Listing: any of [design].
    const any = flatten((await call('get-tree', { tagsAny: ['design'] })).tree);
    expect(any.map((n) => n.nodeId).sort()).toEqual([project.nodeId, task.nodeId, other.nodeId].sort());
    // Listing: all of [design, qa] — the task and the path to it.
    const all = flatten((await call('get-tree', { tagsAll: ['design', 'qa'] })).tree);
    expect(all.map((n) => n.nodeId).sort()).toEqual([project.nodeId, task.nodeId].sort());
    expect(all.find((n) => n.nodeId === task.nodeId).tags).toEqual(['design', 'qa']);
    // The filter is normalised like the tags.
    const shouted = flatten((await call('get-tree', { tagsAny: [' QA '] })).tree);
    expect(shouted.map((n) => n.nodeId).sort()).toEqual([project.nodeId, task.nodeId].sort());
    // No match.
    expect((await call('get-tree', { tagsAny: ['nope'] })).tree).toEqual([]);

    // Searching.
    const searchAny = (await call('search-nodes', { query: 'task', tagsAny: ['design'] })).results;
    expect(searchAny.map((r: Any) => r.nodeId).sort()).toEqual([task.nodeId, other.nodeId].sort());
    const searchAll = (await call('search-nodes', { query: 'task', tagsAll: ['design', 'qa'] })).results;
    expect(searchAll.map((r: Any) => r.nodeId)).toEqual([task.nodeId]);
    expect(searchAll[0].tags).toEqual(['design', 'qa']);
    expect((await call('search-nodes', { query: 'task' })).results.length).toBe(3);
  });

  it('[UTT-AC-6] only a task carries tags', async () => {
    const group = await add({ kind: 'group', text: 'G' });
    const project = await add({ kind: 'project', text: 'P' });
    expect((await failure('add-node', { kind: 'group', text: 'G2', tags: ['a'] })).code).toBe('INVALID_INPUT');
    expect((await failure('add-node', { kind: 'project', text: 'P2', tags: ['a'] })).code).toBe('INVALID_INPUT');
    expect((await failure('update-node', { nodeId: group.nodeId, tags: ['a'] })).code).toBe('NOT_A_TASK');
    expect((await failure('update-node', { nodeId: project.nodeId, tags: ['a'] })).code).toBe('NOT_A_TASK');
    expect((await raw(group.nodeId)).tags).toBeUndefined();
    // A task turned into a group loses its tags; a group turned into a task starts with none.
    const task = await add({ text: 'T', state: 'pending', tags: ['x'] });
    await call('set-kind', { nodeId: task.nodeId, kind: 'group' });
    expect((await raw(task.nodeId)).tags).toBeUndefined();
    await call('set-kind', { nodeId: task.nodeId, kind: 'task' });
    expect((await raw(task.nodeId)).tags).toEqual([]);
  });
});
