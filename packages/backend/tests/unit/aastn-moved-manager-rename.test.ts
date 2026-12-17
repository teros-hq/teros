/**
 * A moved MCA's swap renames its apps (`x` <-> `x-moved`) while the MCA
 * manager may hold one registered (the parked app runs the relayed calls).
 * When the swap gives the MCA app its name back, its tools are offered under
 * that name again, not as `x-moved_*` (AASTN-REQ-18).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db) and the repo's mcas/.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { join, resolve } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { McaManager, renameManagedMca } from '../../src/services/mca-manager';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_moved_manager_rename_${Date.now()}`;
const MCAS = join(resolve(import.meta.dir, '../../../..'), 'mcas');

let client: MongoClient;
let db: Db;
let manager: McaManager;

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
  await db.collection('apps').insertOne({
    appId: 'app_todo_parked',
    mcaId: 'mca.teros.todo-list',
    ownerId: 'work_rename_1',
    ownerType: 'workspace',
    name: 'todo-list-moved',
    status: 'active',
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  });
  manager = new McaManager(db, { mcaBasePath: MCAS, cleanupIntervalMs: 3_600_000, enableMcaLogs: false });
});

afterAll(async () => {
  await manager.shutdown?.();
  await db.dropDatabase();
  await client.close();
});

describe('a registered MCA app renamed by the swap', () => {
  it('renames the tools and the name mapping of a registered app', () => {
    const managed = {
      appName: 'memory-moved',
      tools: [{ name: 'memory-moved_memory-stats', description: '', input_schema: { type: 'object', properties: {} } }],
      toolNameMapping: new Map([
        ['memory-moved_memory-stats', 'memory-stats'],
        ['memory-moved__health-check', '_health_check'],
      ]),
    } as never as Parameters<typeof renameManagedMca>[0];
    renameManagedMca(managed, 'memory');
    expect(managed.appName).toBe('memory');
    expect(managed.tools.map((t) => t.name)).toEqual(['memory_memory-stats']);
    expect([...managed.toolNameMapping]).toEqual([
      ['memory_memory-stats', 'memory-stats'],
      ['memory__health-check', '_health_check'],
    ]);
  });

  it('[AASTN-REQ-18] registered while parked, it offers its tools under its name again once unparked', async () => {
    await manager.registerApp('app_todo_parked');
    const parked = (await manager.getToolsForApp('app_todo_parked')).tools.map((t) => t.name);
    expect(parked).toContain('todo-list-moved_get-tree');

    await db.collection('apps').updateOne({ appId: 'app_todo_parked' }, { $set: { name: 'todo-list' } });
    await manager.registerApp('app_todo_parked');
    const unparked = (await manager.getToolsForApp('app_todo_parked')).tools.map((t) => t.name);
    expect(unparked).toContain('todo-list_get-tree');
    expect(unparked.some((n) => n.startsWith('todo-list-moved_'))).toBe(false);
  });
});
