import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Collection, type Db, type Document, MongoClient, MongoServerError } from 'mongodb';
import '../../src/mca-actions';
import { todoCapability } from '../../src/mca-actions/todo';
import { ensureCollectionIndexes } from '../../src/db';
import { COLLECTIONS } from '../../src/db/collections';
import { TodoEventRecorder } from '../../src/services/todo-event-recorder';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_todo_recorder_order_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_recorder_order';
const APP = 'app_recorder_order';
const USER = 'user_recorder_order';

let client: MongoClient;
let db: Db;

type Any = any;

const today = () => new Date().toISOString().slice(0, 10);

function dbWithNodeLookupDelays(database: Db, delays: Map<string, number>): Db {
  return new Proxy(database, {
    get(target, prop, receiver) {
      if (prop !== 'collection') return Reflect.get(target, prop, receiver);
      return (name: string, ...rest: unknown[]) => {
        const col = (target.collection as Any)(name, ...rest) as Collection<Document>;
        if (name !== COLLECTIONS.todoNodes) return col;
        const findOne = col.findOne.bind(col);
        return new Proxy(col, {
          get(colTarget, colProp, colReceiver) {
            if (colProp !== 'findOne') return Reflect.get(colTarget, colProp, colReceiver);
            return async (filter: Any, options?: Any) => {
              const delay = delays.get(filter?.nodeId) ?? 0;
              if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
              return findOne(filter, options);
            };
          },
        });
      };
    },
  });
}

function barrierOf(parties: number): () => Promise<void> {
  let arrivals = 0;
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return async () => {
    arrivals += 1;
    if (arrivals >= parties) open();
    else await gate;
  };
}

function dbWithStatsUpsertRace(database: Db, parties: number, lose: number): Db {
  const wait = barrierOf(parties);
  let losses = lose;
  return new Proxy(database, {
    get(target, prop, receiver) {
      if (prop !== 'collection') return Reflect.get(target, prop, receiver);
      return (name: string, ...rest: unknown[]) => {
        const col = (target.collection as Any)(name, ...rest) as Collection<Document>;
        if (name !== COLLECTIONS.boardDailyStats) return col;
        const updateOne = col.updateOne.bind(col);
        return new Proxy(col, {
          get(colTarget, colProp, colReceiver) {
            if (colProp !== 'updateOne') return Reflect.get(colTarget, colProp, colReceiver);
            return async (filter: Any, update: Any, options?: Any) => {
              await wait();
              if (losses > 0) {
                losses -= 1;
                throw new MongoServerError({
                  code: 11000,
                  message: 'E11000 duplicate key error collection: board_daily_stats',
                });
              }
              return updateOne(filter, update, options);
            };
          },
        });
      };
    },
  });
}

async function insertNode(nodeId: string, parentId: string | null, kind = 'task', text = nodeId): Promise<void> {
  await db.collection(COLLECTIONS.todoNodes).insertOne({
    workspaceId: WS,
    nodeId,
    parentId,
    kind,
    text,
    position: 0,
    state: 'pending',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

async function activityOf(projectId: string): Promise<Any> {
  return todoCapability.actions['get-project-activity']({ mcaId: MCA_ID, appId: APP }, db, { projectId });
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
  for (const col of [COLLECTIONS.todoNodes, COLLECTIONS.boardEvents, COLLECTIONS.boardDailyStats, 'apps', 'workspaces']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('apps').insertOne({ appId: APP, mcaId: MCA_ID, ownerId: WS });
  await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: USER, name: 'WS', status: 'active' });
});

describe('TodoEventRecorder order (UTTV-REQ-10)', () => {
  it('[UTTV-AC-15] events are newest first in the order they were recorded, though their lookups finish out of order', async () => {
    const projectId = 'n_order_project';
    await insertNode(projectId, null, 'project', 'Project');
    const taskIds = ['n_order_1', 'n_order_2', 'n_order_3', 'n_order_4', 'n_order_5'];
    for (const taskId of taskIds) await insertNode(taskId, projectId);

    const delays = new Map(taskIds.map((taskId, index) => [taskId, (taskIds.length - index) * 100]));
    const recorder = new TodoEventRecorder(dbWithNodeLookupDelays(db, delays));
    for (const taskId of taskIds) {
      recorder.record(WS, 'task_created', { nodeId: taskId, text: taskId, parentId: projectId });
    }
    await recorder.idle();

    const activity = await activityOf(projectId);
    expect(activity.events.map((event: Any) => event.taskId)).toEqual([...taskIds].reverse());
  });

  it('[UTTV-AC-15] concurrent events of a fresh project and day all raise the daily counters', async () => {
    const projectId = 'n_stats_project';
    await insertNode(projectId, null, 'project', 'Stats');
    const taskIds = Array.from({ length: 12 }, (_, index) => `n_stats_${index}`);
    for (const taskId of taskIds) await insertNode(taskId, projectId);

    const recorder = new TodoEventRecorder(dbWithStatsUpsertRace(db, taskIds.length, 1));
    for (const taskId of taskIds) {
      recorder.record(WS, 'task_created', { nodeId: taskId, text: taskId, parentId: projectId });
    }
    await recorder.idle();

    const stats = await db
      .collection(COLLECTIONS.boardDailyStats)
      .findOne({ workspaceId: WS, projectId, date: today() });
    expect(stats?.tasksCreated).toBe(taskIds.length);
    expect(stats?.recentEventIds).toHaveLength(taskIds.length);

    const activity = await activityOf(projectId);
    const day = activity.daily[activity.daily.length - 1];
    expect(day.date).toBe(today());
    expect(day.tasksCreated).toBe(taskIds.length);
  });
});
