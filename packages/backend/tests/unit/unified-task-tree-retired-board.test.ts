/**
 * Unified task tree — the board backend is retired
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-12 removal half).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { capabilityForMca, SYSTEM_CAPABILITIES } from '@teros/shared';
import { syncMcas } from '../../src/scripts/sync-mcas';
import { McaService } from '../../src/services/mca-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_retired_board_test_${Date.now()}`;

const REPO = resolve(import.meta.dir, '../../../..');
const REMOVED = ['mca.teros.board-manager', 'mca.teros.board-runner'];
const WS = 'ws_utt_retired_1';
const USER = 'user_utt_retired_owner';
const AGENT = 'agent_utt_retired_1';

let client: MongoClient;
let db: Db;

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

describe('unified task tree — the board apps are gone', () => {
  it('[UTT-AC-13] no manifest, no capability and no catalogue entry for the board apps, and provisioning installs none of them', async () => {
    // The repository holds no manifest for either app.
    const manifestIds = readdirSync(join(REPO, 'mcas'))
      .filter((dir) => existsSync(join(REPO, 'mcas', dir, 'manifest.json')))
      .map((dir) => JSON.parse(readFileSync(join(REPO, 'mcas', dir, 'manifest.json'), 'utf8')).id as string);
    expect(manifestIds).toContain('mca.teros.todo-list');
    for (const id of REMOVED) expect(manifestIds).not.toContain(id);

    // The `boards` capability is gone; `tasks` is the todo list.
    expect(Object.keys(SYSTEM_CAPABILITIES)).not.toContain('boards');
    expect(SYSTEM_CAPABILITIES.tasks.mcaIds).toEqual(['mca.teros.todo-list']);
    for (const id of REMOVED) expect(capabilityForMca(id)).toBeNull();

    // A database that still has the old catalogue entries and an install (as the
    // development server had them): the catalogue sync that runs before the
    // backend starts drops both.
    const stale = (mcaId: string) => ({
      mcaId,
      name: mcaId,
      status: 'active',
      availability: { enabled: true, hidden: true, system: true, multi: false, role: 'user' },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await db.collection('mca_catalog').insertMany(REMOVED.map(stale));
    await db.collection('apps').insertOne({ appId: 'app_stale_board', mcaId: REMOVED[0], ownerId: WS, ownerType: 'workspace', name: 'board-manager', status: 'active' });
    await syncMcas(false, db);
    expect(await db.collection('mca_catalog').countDocuments({ mcaId: { $in: REMOVED } })).toBe(0);
    expect(await db.collection('mca_catalog').countDocuments({ mcaId: 'mca.teros.todo-list' })).toBe(1);
    expect(await db.collection('apps').countDocuments({ mcaId: { $in: REMOVED } })).toBe(0);

    // Provisioning an agent's system apps installs the todo list and no board app.
    await db.collection('users').insertOne({ userId: USER, role: 'user' });
    await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: USER, name: 'WS', status: 'active' });
    await db.collection('agents').insertOne({ agentId: AGENT, ownerId: USER, workspaceId: WS, name: 'Iria' });
    await new McaService(db).ensureProvisionedApps(AGENT, WS);
    const installed = await db.collection('apps').find({ ownerId: WS }, { projection: { _id: 0, mcaId: 1 } }).toArray();
    const installedIds = installed.map((a) => a.mcaId);
    expect(installedIds).toContain('mca.teros.todo-list');
    for (const id of REMOVED) expect(installedIds).not.toContain(id);
  }, 120_000);
});
