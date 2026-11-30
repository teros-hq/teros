/**
 * The Mission view's read: the recent activity and the daily statistics of a
 * project, limited to the caller's workspace
 * (docs/specs/tasks/20261126_task-tree-views.md, UTTV-REQ-10).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db), with the event recorder
 * wired as server-bootstrap wires it.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { getMcaActionDeps, setMcaActionDeps } from '../../src/mca-actions';
import { PROJECT_ACTIVITY_DAYS, todoCapability } from '../../src/mca-actions/todo';
import { ensureCollectionIndexes } from '../../src/db';
import { COLLECTIONS } from '../../src/db/collections';
import { setTodoEventRecorder } from '../../src/services/todo-event-emitters';
import { TodoEventRecorder } from '../../src/services/todo-event-recorder';
import { TodoSubscriptionService } from '../../src/services/todo-subscription-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_project_activity_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_pact_1';
const WS2 = 'ws_pact_2';
const APP = 'app_pact_1';
const APP2 = 'app_pact_2';
const USER = 'user_pact_owner';

let client: MongoClient;
let db: Db;
let recorder: TodoEventRecorder;
let previousDeps: Record<string, unknown> = {};

type Any = any;

async function callAs(app: string, action: string, body: Record<string, unknown> = {}): Promise<Any> {
  return todoCapability.actions[action]({ mcaId: MCA_ID, appId: app }, db, { callerUserId: USER, ...body });
}

async function failureAs(app: string, action: string, body: Record<string, unknown>): Promise<Any> {
  try {
    await callAs(app, action, body);
  } catch (err) {
    return err;
  }
  throw new Error(`${action} was expected to fail`);
}

async function add(body: Record<string, unknown>, app = APP): Promise<Any> {
  return (await callAs(app, 'add-node', body)).node;
}

const today = () => new Date().toISOString().slice(0, 10);

/** Flush the fire-and-forget emission and the recorder. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await recorder.idle();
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
  for (const col of ['todo_nodes', 'todo_subscriptions', 'apps', 'workspaces', 'board_events', 'board_daily_stats']) {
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
  recorder = new TodoEventRecorder(db);
  setTodoEventRecorder((workspaceId, eventType, payload) => recorder.record(workspaceId, eventType, payload));
  // Events are emitted only where the subscription service is wired, as at bootstrap.
  const svc = new TodoSubscriptionService(db);
  svc.setEventInjector(async () => ({ success: true }));
  previousDeps = { ...getMcaActionDeps() } as Record<string, unknown>;
  setMcaActionDeps({ todoSubscriptions: svc } as any);
});

afterEach(async () => {
  await settle();
  setMcaActionDeps(previousDeps as any);
  setTodoEventRecorder(null);
});

describe('get-project-activity (UTTV-REQ-10)', () => {
  it('[UTTV-AC-15] completing a task of the project adds its event, newest first, and raises the day of the daily statistics; nested projects count', async () => {
    const project = await add({ kind: 'project', text: 'Atlas' });
    const group = await add({ kind: 'group', text: 'Phase 1', parentId: project.nodeId });
    const inner = await add({ kind: 'project', text: 'Atlas mobile', parentId: group.nodeId });
    const task = await add({ text: 'Ship it', state: 'pending', parentId: group.nodeId });
    const innerTask = await add({ text: 'Ship the app', state: 'pending', parentId: inner.nodeId });
    const outside = await add({ text: 'Not in the project', state: 'pending' });
    await settle();

    const before = await callAs(APP, 'get-project-activity', { projectId: project.nodeId });
    expect(before.project).toEqual({ nodeId: project.nodeId, name: 'Atlas' });
    expect(before.events.map((e: Any) => [e.eventType, e.taskId])).toEqual([
      ['task.created', innerTask.nodeId],
      ['task.created', task.nodeId],
    ]);

    await callAs(APP, 'set-state', { nodeId: task.nodeId, state: 'working' });
    await callAs(APP, 'set-state', { nodeId: task.nodeId, state: 'done' });
    await callAs(APP, 'set-state', { nodeId: innerTask.nodeId, state: 'working' });
    await callAs(APP, 'set-state', { nodeId: outside.nodeId, state: 'working' });
    await settle();

    const after = await callAs(APP, 'get-project-activity', { projectId: project.nodeId });
    // Newest first, the inner project's task included, the task outside left out.
    expect(after.events.map((e: Any) => [e.eventType, e.taskId])).toEqual([
      ['task.started', innerTask.nodeId],
      ['task.completed', task.nodeId],
      ['task.started', task.nodeId],
      ['task.created', innerTask.nodeId],
      ['task.created', task.nodeId],
    ]);
    const completed = after.events[1];
    expect(completed).toMatchObject({
      projectId: project.nodeId,
      taskTitle: 'Ship it',
      actor: USER,
      details: { fromStatus: 'working', toStatus: 'done' },
    });
    expect(typeof completed.eventId).toBe('string');
    expect(typeof completed.timestamp).toBe('string');
    expect(completed._id).toBeUndefined();

    // Seven UTC days, today last, each with every counter; today adds up both projects.
    expect(after.daily).toHaveLength(PROJECT_ACTIVITY_DAYS);
    expect(after.daily[PROJECT_ACTIVITY_DAYS - 1]).toEqual({
      date: today(),
      tasksCreated: 2,
      tasksMoved: 3,
      tasksCompleted: 1,
      tasksBlocked: 0,
      tasksArchived: 0,
      tasksStarted: 2,
      progressNotesPosted: 0,
      dependenciesAdded: 0,
      dependenciesRemoved: 0,
      assignmentsMade: 0,
      unassignmentsMade: 0,
    });
    expect(after.daily[0].tasksCreated).toBe(0);
    const dates = after.daily.map((d: Any) => d.date);
    expect([...dates].sort()).toEqual(dates);

    // The inner project reads only its own.
    const innerRead = await callAs(APP, 'get-project-activity', { projectId: inner.nodeId });
    expect(innerRead.events.map((e: Any) => e.taskId)).toEqual([innerTask.nodeId, innerTask.nodeId]);
  });

  it('[UTTV-AC-15] the activity of another workspace\'s project is refused, and its events never reach this workspace', async () => {
    const mine = await add({ kind: 'project', text: 'Mine' });
    const theirs = await add({ kind: 'project', text: 'Theirs' }, APP2);
    await add({ text: 'Their task', state: 'pending', parentId: theirs.nodeId }, APP2);
    await settle();
    // An event of the other workspace stored under this workspace's project id must not leak either.
    await db.collection('board_events').insertOne({
      eventId: 'bevt_foreign', workspaceId: WS2, projectId: mine.nodeId, taskId: 't_x', taskTitle: 'Foreign',
      eventType: 'task.created', actor: USER, timestamp: new Date().toISOString(),
    });

    const refused = await failureAs(APP, 'get-project-activity', { projectId: theirs.nodeId });
    expect(refused.code).toBe('NOT_FOUND');
    const own = await callAs(APP, 'get-project-activity', { projectId: mine.nodeId });
    expect(own.events).toEqual([]);
    expect(own.daily.every((d: Any) => d.tasksCreated === 0)).toBe(true);
  });

  it('[UTTV-AC-15] a node that is not a project is refused with NOT_A_PROJECT', async () => {
    const group = await add({ kind: 'group', text: 'Errands' });
    const refused = await failureAs(APP, 'get-project-activity', { projectId: group.nodeId });
    expect(refused.code).toBe('NOT_A_PROJECT');
  });
});
