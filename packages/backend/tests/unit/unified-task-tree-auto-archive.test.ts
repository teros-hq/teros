/**
 * Unified task tree — finished tasks archive themselves after 15 days
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-23).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db). Time is moved by
 * running the rule with a later `now`, and by back-dating `completedAt`.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { getMcaActionDeps, setMcaActionDeps } from '../../src/mca-actions';
import { AUTO_ARCHIVE_AFTER_DAYS, autoArchiveDoneTasks, todoCapability } from '../../src/mca-actions/todo';
import { AUTO_ARCHIVE_INTERVAL_MS, TodoAutoArchiveService } from '../../src/services/todo-auto-archive-service';
import { setTodoBusDispatch } from '../../src/services/todo-event-emitters';
import { TodoSubscriptionService } from '../../src/services/todo-subscription-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_autoarchive_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const DAY = 24 * 60 * 60 * 1000;

let client: MongoClient;
let db: Db;

type Any = any;

/** One tenant per workspace: the app decides the workspace of every action. */
function tenant(ws: string, app: string) {
  const ctx = { mcaId: MCA_ID, appId: app };
  const call = (action: string, body: Record<string, unknown> = {}): Promise<Any> =>
    todoCapability.actions[action](ctx, db, body);
  return {
    ws,
    call,
    add: async (text: string, extra: Record<string, unknown> = {}): Promise<Any> =>
      (await call('add-node', { text, state: 'pending', ...extra })).node,
  };
}

const A = tenant('ws_utt_aa_1', 'app_utt_aa_1');
const B = tenant('ws_utt_aa_2', 'app_utt_aa_2');

async function raw(nodeId: string): Promise<Any> {
  return db.collection('todo_nodes').findOne({ nodeId }, { projection: { _id: 0 } });
}

/** Mark a task done `days` ago (the done transition, then its completion back-dated). */
async function doneDaysAgo(t: ReturnType<typeof tenant>, nodeId: string, days: number, now: number): Promise<void> {
  await t.call('set-state', { nodeId, state: 'done' });
  await db.collection('todo_nodes').updateOne({ workspaceId: t.ws, nodeId }, { $set: { completedAt: now - days * DAY } });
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
  for (const col of ['todo_nodes', 'apps', 'workspaces']) {
    await db.collection(col).deleteMany({});
  }
  for (const t of [A, B]) {
    await db.collection('apps').insertOne({ appId: t === A ? 'app_utt_aa_1' : 'app_utt_aa_2', mcaId: MCA_ID, ownerId: t.ws });
    await db.collection('workspaces').insertOne({ workspaceId: t.ws, ownerId: `owner_${t.ws}`, name: t.ws, status: 'active' });
  }
});

describe('unified task tree — auto-archive after 15 days', () => {
  it('[UTT-AC-26] a task done 15 days ago is archived by the next check with a system log entry; done 14 days ago it is not; a review task of any age is not', async () => {
    const now = Date.now();
    expect(AUTO_ARCHIVE_AFTER_DAYS).toBe(15);
    const old = await A.add('Done 15 days ago');
    const recent = await A.add('Done 14 days ago');
    const review = await A.add('In review for 90 days');
    const cancelled = await A.add('Cancelled 40 days ago');
    const otherWs = await B.add('Done 30 days ago in another workspace');
    await doneDaysAgo(A, old.nodeId, 15, now);
    await doneDaysAgo(A, recent.nodeId, 14, now);
    await A.call('set-state', { nodeId: review.nodeId, state: 'working' });
    await A.call('set-state', { nodeId: review.nodeId, state: 'review' });
    await db.collection('todo_nodes').updateOne({ nodeId: review.nodeId }, { $set: { updatedAt: now - 90 * DAY } });
    await A.call('set-state', { nodeId: cancelled.nodeId, state: 'cancelled' });
    await db.collection('todo_nodes').updateOne({ nodeId: cancelled.nodeId }, { $set: { completedAt: now - 40 * DAY } });
    await doneDaysAgo(B, otherWs.nodeId, 30, now);

    const result = await autoArchiveDoneTasks(db, now);
    expect(result.archived).toBe(2);

    const archived = await raw(old.nodeId);
    expect(archived.archived).toBe(true);
    expect(archived.archivedAt).toBe(now);
    expect(archived.state).toBe('done');
    const entry = archived.log.at(-1);
    expect(entry.text).toBe('Archived automatically: done for 15 days or more');
    expect(entry.actor).toEqual({ kind: 'system' });

    expect((await raw(recent.nodeId)).archived).toBeUndefined();
    expect((await raw(review.nodeId)).archived).toBeUndefined();
    // Cancelled tasks stay (the rule archives done tasks only).
    expect((await raw(cancelled.nodeId)).archived).toBeUndefined();
    // Every workspace is checked.
    expect((await raw(otherWs.nodeId)).archived).toBe(true);

    // It left the default views and is restored like any archived task.
    expect((await A.call('get-tree')).tree.map((n: Any) => n.nodeId)).not.toContain(old.nodeId);
    // A second check archives nothing more; a day later the 14-day task goes.
    expect((await autoArchiveDoneTasks(db, now)).archived).toBe(0);
    expect((await autoArchiveDoneTasks(db, now + DAY)).archived).toBe(1);
    expect((await raw(recent.nodeId)).archived).toBe(true);
  });

  it('[UTT-AC-27] a done task with a working task below it is not archived; once the child is done and 15 days have passed since the parent completion, both are archived', async () => {
    const now = Date.now();
    const parent = await A.add('Parent');
    const child = await A.add('Child', { parentId: parent.nodeId });
    const grandchild = await A.add('Grandchild', { parentId: child.nodeId });
    await A.call('set-state', { nodeId: grandchild.nodeId, state: 'working' });
    // The parent is completed on its own (set-state does not cascade) 20 days ago.
    await doneDaysAgo(A, parent.nodeId, 20, now);
    await doneDaysAgo(A, child.nodeId, 20, now);
    expect((await raw(grandchild.nodeId)).state).toBe('working');

    expect((await autoArchiveDoneTasks(db, now)).archived).toBe(0);
    expect((await raw(parent.nodeId)).archived).toBeUndefined();
    expect((await raw(child.nodeId)).archived).toBeUndefined();

    // The last open task below finishes today: the parent's completion is
    // 20 days old, so the whole subtree goes at the next check.
    await A.call('set-state', { nodeId: grandchild.nodeId, state: 'done' });
    expect((await autoArchiveDoneTasks(db, now)).archived).toBe(3);
    for (const id of [parent.nodeId, child.nodeId, grandchild.nodeId]) {
      const n = await raw(id);
      expect(n.archived).toBe(true);
      expect(n.log.at(-1).actor).toEqual({ kind: 'system' });
    }
    expect((await raw(parent.nodeId)).log.at(-1).text).toBe('Archived automatically: done for 15 days or more');
    expect((await raw(grandchild.nodeId)).log.at(-1).text).toBe('Archived automatically with "Parent"');
  });

  it('[UTT-AC-27] a cancelled task below does not hold its parent back, and a done child of an open parent archives on its own', async () => {
    const now = Date.now();
    const parent = await A.add('Parent');
    const cancelledChild = await A.add('Dropped', { parentId: parent.nodeId });
    await A.call('set-state', { nodeId: cancelledChild.nodeId, state: 'cancelled' });
    await doneDaysAgo(A, parent.nodeId, 16, now);

    const open = await A.add('Open parent');
    const doneChild = await A.add('Done child', { parentId: open.nodeId });
    await doneDaysAgo(A, doneChild.nodeId, 16, now);

    expect((await autoArchiveDoneTasks(db, now)).archived).toBe(3);
    expect((await raw(parent.nodeId)).archived).toBe(true);
    expect((await raw(cancelledChild.nodeId)).archived).toBe(true);
    expect((await raw(doneChild.nodeId)).archived).toBe(true);
    expect((await raw(open.nodeId)).archived).toBeUndefined();
  });

  it('[UTT-AC-28] a task restored after being archived automatically stays in the tree at the next check; completed again, it is archived 15 days later', async () => {
    const now = Date.now();
    const task = await A.add('Comes back');
    await doneDaysAgo(A, task.nodeId, 30, now);
    expect((await autoArchiveDoneTasks(db, now)).archived).toBe(1);

    // Restored like any archived task.
    const restored = (await A.call('set-archived', { nodeId: task.nodeId, archived: false })).node;
    expect(restored.archived).toBe(false);
    expect(typeof (await raw(task.nodeId)).unarchivedAt).toBe('number');

    // It stays, today and long after, while it is not completed again.
    expect((await autoArchiveDoneTasks(db, Date.now())).archived).toBe(0);
    expect((await autoArchiveDoneTasks(db, Date.now() + 60 * DAY)).archived).toBe(0);
    expect((await raw(task.nodeId)).archived).toBe(false);

    // Completed again: reopened and done once more.
    await A.call('set-state', { nodeId: task.nodeId, state: 'working' });
    await A.call('set-state', { nodeId: task.nodeId, state: 'done' });
    const completedAgainAt = (await raw(task.nodeId)).completedAt as number;
    expect((await autoArchiveDoneTasks(db, completedAgainAt + 14 * DAY)).archived).toBe(0);
    expect((await autoArchiveDoneTasks(db, completedAgainAt + 15 * DAY)).archived).toBe(1);
    expect((await raw(task.nodeId)).archived).toBe(true);
  });

  it('[UTT-AC-26] the rule emits no to-do event: a pass over many tasks wakes no subscriber and fires no trigger', async () => {
    const now = Date.now();
    const task = await A.add('Quiet');
    await doneDaysAgo(A, task.nodeId, 20, now);
    const previousDeps = { ...getMcaActionDeps() } as Record<string, unknown>;
    const busEvents: string[] = [];
    setMcaActionDeps({ todoSubscriptions: new TodoSubscriptionService(db) } as any);
    setTodoBusDispatch(async (event) => {
      busEvents.push(event.topic);
    });
    try {
      expect((await autoArchiveDoneTasks(db, now)).archived).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(busEvents).toEqual([]);
      // A manual restore does emit, as before.
      await A.call('set-archived', { nodeId: task.nodeId, archived: false });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(busEvents).toEqual(['todo.task_updated']);
    } finally {
      setMcaActionDeps(previousDeps as any);
      setTodoBusDispatch(null);
    }
  });

  it('[UTT-AC-26] a task created in the tree carries unarchivedAt null, and the service runs the rule', async () => {
    const now = Date.now();
    const task = await A.add('Service pass');
    expect((await raw(task.nodeId)).unarchivedAt).toBeNull();
    await doneDaysAgo(A, task.nodeId, 15, now);
    expect(AUTO_ARCHIVE_INTERVAL_MS).toBeLessThanOrEqual(DAY);
    const service = new TodoAutoArchiveService(db);
    expect(await service.run()).toBe(1);
    expect((await raw(task.nodeId)).archived).toBe(true);
    expect(await service.run()).toBe(0);
  });
});
