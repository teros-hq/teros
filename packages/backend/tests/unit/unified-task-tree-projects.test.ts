/**
 * Unified task tree — what an agent does with projects through the todo
 * actions (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-12, the
 * additive part): create, read, update, archive and list projects with their
 * context, set and filter by tags, and read the status of a project.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import '../../src/mca-actions';
import { todoCapability } from '../../src/mca-actions/todo';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_projects_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_utt_proj_1';
const APP = 'app_utt_proj_1';
const USER = 'user_utt_proj_owner';
const AGENT = 'agent_utt_proj_1';

let client: MongoClient;
let db: Db;

const ctx = { mcaId: MCA_ID, appId: APP };

type Any = any;

/** A call as the thin client sends it when an agent uses the tool. */
async function call(action: string, body: Record<string, unknown> = {}): Promise<Any> {
  return todoCapability.actions[action](ctx, db, { ...body, callerAgentId: AGENT, callerUserId: USER });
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
  for (const col of ['todo_nodes', 'apps', 'workspaces', 'agents']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('apps').insertOne({ appId: APP, mcaId: MCA_ID, ownerId: WS });
  await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: USER, name: 'WS', status: 'active' });
  await db.collection('agents').insertOne({ agentId: AGENT, workspaceId: WS, name: 'Iria' });
});

describe('unified task tree — projects and tags through mca.teros.todo-list', () => {
  it('[UTT-AC-13] an agent creates a project, tags a task and reads the status of the project', async () => {
    // Create a project (with its context) and tasks in it.
    const project = await add({ kind: 'project', text: 'Atlas', description: 'Launch', context: 'Ship in March.' });
    const group = await add({ kind: 'group', text: 'Phase 1', parentId: project.nodeId });
    const planning = await add({ text: 'Idea', parentId: project.nodeId });
    const pending = await add({ text: 'Ready', state: 'pending', parentId: group.nodeId });
    const working = await add({ text: 'In flight', state: 'pending', parentId: group.nodeId });
    const blocked = await add({ text: 'Stuck', state: 'pending', parentId: group.nodeId });
    const done = await add({ text: 'Finished', state: 'pending', parentId: project.nodeId });
    const nested = await add({ kind: 'project', text: 'Atlas mobile', context: 'iOS first.', parentId: project.nodeId });
    const nestedTask = await add({ text: 'Nested review', state: 'pending', parentId: nested.nodeId });
    await add({ text: 'Outside', state: 'pending' });

    await call('set-state', { nodeId: working.nodeId, state: 'working' });
    await call('set-state', { nodeId: blocked.nodeId, state: 'working' });
    await call('set-state', { nodeId: blocked.nodeId, state: 'blocked', reason: 'Needs the API key' });
    await call('set-state', { nodeId: done.nodeId, state: 'done' });
    await call('set-state', { nodeId: nestedTask.nodeId, state: 'working' });
    await call('set-state', { nodeId: nestedTask.nodeId, state: 'review' });
    await call('assign-node', { nodeId: working.nodeId, assignee: { kind: 'agent', id: AGENT } });
    // An agent turn runs in the working task's conversation.
    await db.collection('todo_nodes').updateOne(
      { workspaceId: WS, nodeId: working.nodeId },
      { $set: { running: true, channelId: 'ch_running' } },
    );

    // Tag a task.
    const tagged = (await call('update-node', { nodeId: pending.nodeId, tags: ['Backend', ' urgent '] })).node;
    expect(tagged.tags).toEqual(['backend', 'urgent']);

    // Read the status of the project.
    const status = await call('get-project-status', { projectId: project.nodeId });
    expect(status.project).toEqual({ nodeId: project.nodeId, name: 'Atlas', archived: false });
    expect(status.counts).toEqual({ planning: 1, pending: 1, working: 1, blocked: 1, review: 1, done: 1, cancelled: 0 });
    expect(status.total).toBe(6);
    expect(status.running).toEqual([
      { nodeId: working.nodeId, text: 'In flight', state: 'working', assignee: { kind: 'agent', id: AGENT }, channelId: 'ch_running' },
    ]);
    expect(status.blocked).toEqual([
      { nodeId: blocked.nodeId, text: 'Stuck', blockedReason: 'Needs the API key', assignee: null },
    ]);
    expect(planning.state).toBe('planning');

    // The nested project has its own status.
    const nestedStatus = await call('get-project-status', { projectId: nested.nodeId });
    expect(nestedStatus.total).toBe(1);
    expect(nestedStatus.counts.review).toBe(1);

    // Not a project.
    expect((await failure('get-project-status', { projectId: group.nodeId })).code).toBe('NOT_A_PROJECT');
    expect((await failure('get-project-status', { projectId: 'tn_missing' })).code).toBe('NOT_FOUND');
  });

  it('[UTT-AC-13] an agent reads, updates, lists and archives projects, context included', async () => {
    const atlas = await add({ kind: 'project', text: 'Atlas', description: 'Launch', context: 'Ship in March.' });
    const mobile = await add({ kind: 'project', text: 'Atlas mobile', context: 'iOS first.', parentId: atlas.nodeId });
    const borealis = await add({ kind: 'project', text: 'Borealis' });
    await add({ text: 'A', state: 'pending', parentId: atlas.nodeId });
    await add({ text: 'B', state: 'pending', parentId: mobile.nodeId });

    // Read.
    const read = (await call('get-node', { nodeId: atlas.nodeId })).node;
    expect(read).toMatchObject({ kind: 'project', text: 'Atlas', description: 'Launch', context: 'Ship in March.' });

    // Update.
    await call('update-node', { nodeId: atlas.nodeId, text: 'Atlas v2', context: 'Ship in April.' });

    // List: tree order, context, the project a project is nested in, counts.
    const listed = (await call('list-projects')).projects;
    expect(listed.map((p: Any) => p.name)).toEqual(['Atlas v2', 'Atlas mobile', 'Borealis']);
    expect(listed[0]).toMatchObject({
      nodeId: atlas.nodeId, parentId: null, name: 'Atlas v2', description: 'Launch', context: 'Ship in April.',
      project: null, archived: false, total: 2,
    });
    expect(listed[0].counts.pending).toBe(2);
    expect(listed[1]).toMatchObject({ name: 'Atlas mobile', context: 'iOS first.', project: { nodeId: atlas.nodeId, name: 'Atlas v2' }, total: 1 });
    expect(listed[2]).toMatchObject({ name: 'Borealis', context: '', total: 0 });

    // Archive: a project archives as a whole, with active tasks below it.
    const archived = (await call('set-archived', { nodeId: atlas.nodeId, archived: true })).node;
    expect(archived.archived).toBe(true);
    expect((await call('get-tree')).tree.map((n: Any) => n.text)).toEqual(['Borealis']);
    expect((await call('list-projects')).projects.map((p: Any) => p.name)).toEqual(['Borealis']);
    expect((await call('list-projects', { includeArchived: true })).projects.map((p: Any) => p.name)).toEqual([
      'Atlas v2', 'Atlas mobile', 'Borealis',
    ]);
    // Its tasks keep their own flag: they return with the project.
    const restored = (await call('set-archived', { nodeId: atlas.nodeId, archived: false })).node;
    expect(restored.archived).toBe(false);
    expect((await call('list-projects')).projects.map((p: Any) => p.name)).toEqual(['Atlas v2', 'Atlas mobile', 'Borealis']);
    expect((await call('get-project-status', { projectId: atlas.nodeId })).total).toBe(2);

    // A task with active children still cannot be archived (the rule is unchanged for tasks and groups).
    const parent = await add({ text: 'Parent', state: 'pending' });
    await add({ text: 'Child', state: 'pending', parentId: parent.nodeId });
    expect((await failure('set-archived', { nodeId: parent.nodeId, archived: true })).code).toBe('HAS_ACTIVE_CHILDREN');
    expect((await raw(parent.nodeId)).archived).toBeUndefined();
  });

  it('[UTT-AC-13] the status of a project leaves archived tasks out', async () => {
    const project = await add({ kind: 'project', text: 'Atlas' });
    const kept = await add({ text: 'Kept', state: 'pending', parentId: project.nodeId });
    const gone = await add({ text: 'Gone', state: 'pending', parentId: project.nodeId });
    await call('set-state', { nodeId: gone.nodeId, state: 'done' });
    await call('set-archived', { nodeId: gone.nodeId, archived: true });
    const status = await call('get-project-status', { projectId: project.nodeId });
    expect(status.total).toBe(1);
    expect(status.counts.done).toBe(0);
    expect(status.counts.pending).toBe(1);
    expect(kept.state).toBe('pending');
  });
});
