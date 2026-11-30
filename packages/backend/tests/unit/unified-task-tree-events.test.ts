/**
 * Unified task tree — events and daily statistics of the tasks of the tree,
 * and subscriptions on tree nodes
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-14).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db), with the recorder and
 * the subscription service wired as server-bootstrap wires them.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { getMcaActionDeps, setMcaActionDeps } from '../../src/mca-actions';
import { todoCapability } from '../../src/mca-actions/todo';
import { ensureCollectionIndexes } from '../../src/db';
import { COLLECTIONS } from '../../src/db/collections';
import { setTodoEventRecorder } from '../../src/services/todo-event-emitters';
import { TodoEventRecorder, recordedEventOf } from '../../src/services/todo-event-recorder';
import { TodoSubscriptionService } from '../../src/services/todo-subscription-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_events_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_utt_ev_1';
const WS2 = 'ws_utt_ev_2';
const APP = 'app_utt_ev_1';
const APP2 = 'app_utt_ev_2';
const USER = 'user_utt_ev_owner';
const AGENT = 'agent_utt_ev_1';
const CH = 'ch_utt_ev_subscriber';

let client: MongoClient;
let db: Db;
let svc: TodoSubscriptionService;
let recorder: TodoEventRecorder;
let injected: Array<{ channelId: string; event: any }> = [];
let previousDeps: Record<string, unknown> = {};

type Any = any;

async function callAs(app: string, action: string, body: Record<string, unknown> = {}): Promise<Any> {
  return todoCapability.actions[action]({ mcaId: MCA_ID, appId: app }, db, { callerUserId: USER, ...body });
}

const call = (action: string, body: Record<string, unknown> = {}) => callAs(APP, action, body);

async function add(body: Record<string, unknown>, app = APP): Promise<Any> {
  return (await callAs(app, 'add-node', body)).node;
}

/** Flush the fire-and-forget delivery and the recorder. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await recorder.idle();
}

const today = () => new Date().toISOString().slice(0, 10);

async function events(filter: Record<string, unknown>): Promise<Any[]> {
  return db.collection('board_events').find(filter, { projection: { _id: 0 } }).sort({ timestamp: 1 }).toArray();
}

async function stats(workspaceId: string, projectId: string | null): Promise<Any> {
  return db.collection('board_daily_stats').findOne({ workspaceId, projectId, date: today() }, { projection: { _id: 0 } });
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
  await ensureCollectionIndexes(db.collection(COLLECTIONS.boardDailyStats), COLLECTIONS.boardDailyStats);
  await ensureCollectionIndexes(db.collection(COLLECTIONS.boardEvents), COLLECTIONS.boardEvents);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  for (const col of ['todo_nodes', 'todo_subscriptions', 'apps', 'channels', 'workspaces', 'agents', 'board_events', 'board_daily_stats']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('apps').insertMany([
    { appId: APP, mcaId: MCA_ID, ownerId: WS },
    { appId: APP2, mcaId: MCA_ID, ownerId: WS2 },
  ]);
  await db.collection('workspaces').insertMany([
    { workspaceId: WS, ownerId: USER, name: 'WS', status: 'active' },
    { workspaceId: WS2, ownerId: USER, name: 'WS2', status: 'active' },
  ]);
  await db.collection('channels').insertOne({ channelId: CH, userId: USER, workspaceId: WS, agentId: AGENT });
  await db.collection('agents').insertOne({ agentId: AGENT, workspaceId: WS, name: 'Watcher' });

  svc = new TodoSubscriptionService(db);
  injected = [];
  svc.setEventInjector(async (event) => {
    injected.push({ channelId: event.channelId, event });
    return { success: true };
  });
  recorder = new TodoEventRecorder(db);
  setTodoEventRecorder((workspaceId, eventType, payload) => recorder.record(workspaceId, eventType, payload));
  previousDeps = { ...getMcaActionDeps() } as Record<string, unknown>;
  setMcaActionDeps({ todoSubscriptions: svc } as any);
  await settle();
});

afterEach(async () => {
  await settle();
  setMcaActionDeps(previousDeps as any);
  setTodoEventRecorder(null);
});

describe('unified task tree — events and daily statistics', () => {
  it('[UTT-AC-15] completing a task of a project records an event and raises the statistics of the day for that workspace and project; a subscriber to that event is called', async () => {
    const project = await add({ kind: 'project', text: 'Atlas' });
    const group = await add({ kind: 'group', text: 'Phase 1', parentId: project.nodeId });
    const task = await add({ text: 'Ship it', state: 'pending', parentId: group.nodeId });
    const loose = await add({ text: 'Loose task', state: 'pending' });
    await settle();

    // A subscriber to the completion of the tasks of the project (a tree node).
    const sub = await call('subscribe-to-todo', {
      callerAgentId: AGENT,
      callerChannelId: CH,
      filter: { eventTypes: ['task_completed'], groupNodeIds: [project.nodeId] },
    });
    expect(sub.created).toBe(true);
    injected = [];

    await call('set-state', { nodeId: task.nodeId, state: 'done' });
    await call('set-state', { nodeId: loose.nodeId, state: 'done' });
    await settle();

    // The event, keyed by workspace and project.
    const completed = await events({ eventType: 'task.completed' });
    expect(completed.length).toBe(2);
    const inProject = completed.find((e) => e.taskId === task.nodeId);
    expect(inProject).toMatchObject({
      workspaceId: WS,
      projectId: project.nodeId,
      taskId: task.nodeId,
      taskTitle: 'Ship it',
      eventType: 'task.completed',
      actor: USER,
      details: { fromStatus: 'pending', toStatus: 'done' },
    });
    expect(inProject.eventId).toMatch(/^bevt_/);
    expect(inProject.timestamp.slice(0, 10)).toBe(today());
    // A task in no project is keyed by workspace alone.
    expect(completed.find((e) => e.taskId === loose.nodeId)).toMatchObject({ workspaceId: WS, projectId: null });

    // The statistics of the day, for that workspace and project.
    const projectStats = await stats(WS, project.nodeId);
    expect(projectStats).toMatchObject({
      workspaceId: WS,
      projectId: project.nodeId,
      date: today(),
      tasksCreated: 1,
      tasksCompleted: 1,
      tasksMoved: 1,
      tasksBlocked: 0,
      activeAgents: [USER],
    });
    expect(projectStats.recentEventIds).toContain(inProject.eventId);
    const workspaceStats = await stats(WS, null);
    expect(workspaceStats).toMatchObject({ projectId: null, tasksCreated: 1, tasksCompleted: 1 });
    // One document per workspace, project and day.
    expect(await db.collection('board_daily_stats').countDocuments({ workspaceId: WS })).toBe(2);

    // The subscriber was called with the completion of the project's task only.
    const delivered = injected.filter((i) => i.channelId === CH);
    expect(delivered.length).toBe(1);
    expect(delivered[0].event.metadata.todoEventType).toBe('task_completed');
    expect(delivered[0].event.metadata.nodeId).toBe(task.nodeId);
  });

  it('[UTT-AC-15] the events the board recorded are recorded for tree tasks, with their statistics', async () => {
    const project = await add({ kind: 'project', text: 'Atlas' });
    const task = await add({ text: 'Task', state: 'pending', parentId: project.nodeId });
    const blocker = await add({ text: 'Blocker', state: 'pending', parentId: project.nodeId });
    await call('assign-node', { nodeId: task.nodeId, assignee: { kind: 'agent', id: AGENT } });
    await call('add-dependency', { nodeId: task.nodeId, blockerNodeId: blocker.nodeId });
    await call('remove-dependency', { nodeId: task.nodeId, blockerNodeId: blocker.nodeId });
    // The agent takes its own task: a person's move would wait in its queue (APO-REQ-2).
    await call('set-state', { nodeId: task.nodeId, state: 'working', callerAgentId: AGENT });
    await call('add-log-entry', { nodeId: task.nodeId, text: 'Halfway there' });
    await call('set-state', { nodeId: task.nodeId, state: 'blocked', reason: 'Needs a key' });
    await call('set-state', { nodeId: task.nodeId, state: 'working' });
    await call('set-state', { nodeId: task.nodeId, state: 'review' });
    await call('set-state', { nodeId: task.nodeId, state: 'done' });
    await call('update-node', { nodeId: task.nodeId, tags: ['x'] });
    await call('assign-node', { nodeId: task.nodeId, assignee: null });
    await call('set-archived', { nodeId: task.nodeId, archived: true });
    await call('set-archived', { nodeId: task.nodeId, archived: false });
    await call('set-state', { nodeId: blocker.nodeId, state: 'cancelled' });
    await call('delete-node', { nodeId: blocker.nodeId });
    // Not recorded: a planned day, a reparenting, and anything about a group or a project.
    await call('plan-node', { nodeId: task.nodeId, day: '2026-12-01' });
    await call('move-node', { nodeId: task.nodeId, newParentId: null });
    await call('update-node', { nodeId: project.nodeId, context: 'New context' });
    await settle();

    const recorded = await events({ workspaceId: WS });
    const types = recorded.map((e) => e.eventType).sort();
    expect(types).toEqual(
      [
        'task.created', 'task.created',
        'task.assigned',
        'task.dependency_added',
        'task.dependency_removed',
        'task.started',
        'task.progress_note',
        'task.blocked',
        'task.started',
        'task.moved', // → review
        'task.completed',
        'task.updated',
        'task.unassigned',
        'task.archived',
        'task.unarchived',
        'task.cancelled',
        'task.deleted',
      ].sort(),
    );
    // Every one of them belongs to the project.
    expect(recorded.every((e) => e.projectId === project.nodeId)).toBe(true);
    expect(recorded.find((e) => e.eventType === 'task.blocked').details).toMatchObject({ toStatus: 'blocked', note: 'Needs a key' });
    expect(recorded.find((e) => e.eventType === 'task.progress_note').details).toMatchObject({ note: 'Halfway there' });
    expect(recorded.find((e) => e.eventType === 'task.dependency_added').details).toMatchObject({ dependsOnTaskId: blocker.nodeId });
    expect(recorded.find((e) => e.eventType === 'task.deleted').taskId).toBe(blocker.nodeId);

    expect(await stats(WS, project.nodeId)).toMatchObject({
      tasksCreated: 2,
      tasksMoved: 6, // working, blocked, working, review, done, cancelled
      tasksStarted: 2,
      tasksBlocked: 1,
      tasksCompleted: 1,
      tasksArchived: 1,
      progressNotesPosted: 1,
      dependenciesAdded: 1,
      dependenciesRemoved: 1,
      assignmentsMade: 1,
      unassignmentsMade: 1,
    });
    // Nothing was recorded outside the project.
    expect(await stats(WS, null)).toBeNull();
  });

  it('[UTT-AC-15] two workspaces keep their own events and statistics on the same day', async () => {
    const a = await add({ text: 'In WS', state: 'pending' }, APP);
    const b = await add({ text: 'In WS2', state: 'pending' }, APP2);
    await callAs(APP, 'set-state', { nodeId: a.nodeId, state: 'done' });
    await callAs(APP2, 'set-state', { nodeId: b.nodeId, state: 'done' });
    await settle();
    expect(await stats(WS, null)).toMatchObject({ workspaceId: WS, tasksCreated: 1, tasksCompleted: 1 });
    expect(await stats(WS2, null)).toMatchObject({ workspaceId: WS2, tasksCreated: 1, tasksCompleted: 1 });
    expect((await events({ workspaceId: WS2 })).every((e) => e.taskId === b.nodeId)).toBe(true);
  });

  it('[UTT-AC-15] events with no board equivalent are not recorded', () => {
    expect(recordedEventOf('task_planned', { nodeId: 'tn_1' })).toBeNull();
    expect(recordedEventOf('task_moved', { nodeId: 'tn_1' })).toBeNull();
    expect(recordedEventOf('global_play_changed', {})).toBeNull();
    expect(recordedEventOf('agent_slots_changed', { agentId: 'a', slots: 2 })).toMatchObject({
      eventType: 'board.agent_slots_changed',
      details: { agentId: 'a', slots: 2 },
    });
  });
});
