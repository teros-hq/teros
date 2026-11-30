/**
 * Unit tests for ChannelManager.renameChannel.
 *
 * The block on channels linked to a board task went with the board
 * (UTT-REQ-1): the old `tasks` collection is not read.
 *
 * Coverage:
 *   1. Channel → rename succeeds (metadata.name updated), whatever the old
 *      `tasks` collection holds.
 *   2. Missing channel → no-op (updateOne on a missing doc does not throw).
 *
 * Uses a mock Db with in-memory storage — no real MongoDB needed.
 */

import { describe, expect, test, mock, beforeEach } from 'bun:test';
import type { Collection, Db } from 'mongodb';
import { ChannelManager } from './channel-manager';

// ─── Mock helpers ──────────────────────────────────────────────────────────────

function createMockCollection<T = any>() {
  const store = new Map<string, T & { channelId?: string; taskId?: string }>();

  const matches = (doc: any, filter: Record<string, any>) =>
    Object.entries(filter).every(([k, v]) =>
      v && typeof v === 'object' && '$ne' in v ? doc[k] !== v.$ne : doc[k] === v,
    );

  const findOne = mock((filter: Record<string, any>) => {
    const results = [...store.values()].filter((doc) => matches(doc, filter));
    return Promise.resolve(results[0] ?? null);
  });

  const updateOne = mock(
    (filter: Record<string, any>, update: Record<string, any>) => {
      const target = [...store.values()].find((doc) => matches(doc, filter));
      if (!target) return Promise.resolve({ matchedCount: 0, modifiedCount: 0 });
      if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
          if (k.includes('.')) {
            // dotted path: only the one we use — metadata.name / top-level
            const [root, leaf] = k.split('.');
            (target as any)[root] = (target as any)[root] || {};
            (target as any)[root][leaf] = v;
          } else {
            (target as any)[k] = v;
          }
        }
      }
      return Promise.resolve({ matchedCount: 1, modifiedCount: 1 });
    },
  );

  return {
    store,
    findOne,
    updateOne,
    collection: {
      findOne,
      updateOne,
      insertOne: mock((doc: any) => {
        store.set(doc.channelId ?? doc.taskId ?? String(store.size), doc);
        return Promise.resolve({ acknowledged: true });
      }),
      find: () => ({ sort: () => ({ limit: () => ({ toArray: () => Promise.resolve([...store.values()]) }) }) }),
    } as unknown as Collection<T>,
  };
}

function createMockDb(collections: Record<string, ReturnType<typeof createMockCollection>>) {
  // ChannelManager/BoardService resolve collections via db.collection(name)
  const db = {
    collection: (name: string) =>
      (collections[name] ?? createMockCollection()).collection,
  } as unknown as Db;
  return { db };
}

// ChannelManager constructor: (db, providerService, idGenerator?, featureFlagService?)
const stubProviderService = {} as any;

function makeManager(collections: Record<string, ReturnType<typeof createMockCollection>>) {
  const { db } = createMockDb(collections);
  return { manager: new ChannelManager(db as any, stubProviderService) };
}

// ─── Tests ─────────────────────────────────────────────────────────────────────

describe('ChannelManager.renameChannel', () => {
  let channels: ReturnType<typeof createMockCollection>;
  let tasks: ReturnType<typeof createMockCollection>;

  beforeEach(() => {
    channels = createMockCollection();
    tasks = createMockCollection();
  });

  test('renames an unlinked channel (no regression)', async () => {
    channels.store.set('ch_free', { channelId: 'ch_free', metadata: { name: 'Old name' } } as any);

    const { manager } = makeManager({ channels, tasks });
    await manager.renameChannel('ch_free', 'New name');

    const doc = channels.store.get('ch_free') as any;
    expect(doc.metadata.name).toBe('New name');
    expect(doc.updatedAt).toBeString();
  });

  test('[UTT-AC-1] renames a channel an old board task points at, without reading the old tasks collection', async () => {
    channels.store.set('ch_task', { channelId: 'ch_task', metadata: { name: 'Task conv' } } as any);
    tasks.store.set('task_1', { taskId: 'task_1', channelId: 'ch_task', title: 'Fix the login bug' } as any);

    const { manager } = makeManager({ channels, tasks });
    await manager.renameChannel('ch_task', 'Another name');

    expect((channels.store.get('ch_task') as any).metadata.name).toBe('Another name');
    expect(tasks.findOne).not.toHaveBeenCalled();
  });

  test('rename of a missing channel is a no-op (no throw)', async () => {
    const { manager } = makeManager({ channels, tasks });
    // updateOne on a missing doc does not throw — same as before the change
    await manager.renameChannel('ch_missing', 'Whatever');
    expect(channels.store.size).toBe(0);
  });
});
