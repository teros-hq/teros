/**
 * Unified task tree — the Tasks app is in every workspace
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-25).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { createSetScopeHandler } from '../../src/handlers/domains/app/set-scope';
import { createUninstallAppHandler } from '../../src/handlers/domains/app/uninstall';
import migration from '../../src/migrations/20261126_004_tasks_app_everywhere';
import { MIGRATIONS } from '../../src/migrations/runner';
import { McaService, TASKS_MCA_ID } from '../../src/services/mca-service';
import { WorkspaceService } from '../../src/services/workspace-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_tasks_app_test_${Date.now()}`;
const OWNER = 'user_utt_tasks_owner';

let client: MongoClient;
let db: Db;

type Any = any;

const volumeService = { createWorkspace: async () => ({ volumeId: `vol_${Math.random().toString(36).slice(2)}` }) } as Any;

async function tasksApps(workspaceId: string): Promise<Any[]> {
  return db.collection('apps').find({ ownerId: workspaceId, mcaId: TASKS_MCA_ID }, { projection: { _id: 0 } }).toArray();
}

async function refusal(fn: () => Promise<unknown>): Promise<Any> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected a refusal');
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
  for (const col of ['apps', 'workspaces', 'mca_catalog', 'agent_app_access']) await db.collection(col).deleteMany({});
  await db.collection('mca_catalog').insertOne({
    mcaId: TASKS_MCA_ID,
    name: 'Tasks',
    status: 'active',
    availability: { enabled: true, hidden: true, system: true, multi: false, role: 'user' },
  });
});

describe('unified task tree — the Tasks app is mandatory', () => {
  it('[UTT-AC-34] a new workspace has the Tasks app installed and active; uninstalling, disabling or making it private is refused', async () => {
    const workspace = await new WorkspaceService(db, volumeService).createWorkspace(OWNER, { name: 'Fresh' }, { skipBillingGate: true });

    const [app, ...more] = await tasksApps(workspace.workspaceId);
    expect(more).toEqual([]);
    expect(app).toMatchObject({
      mcaId: TASKS_MCA_ID,
      ownerId: workspace.workspaceId,
      ownerType: 'workspace',
      installedBy: OWNER,
      scope: 'shared',
      name: 'todo-list',
      status: 'active',
      volumes: [{ volumeId: workspace.volumeId, mountPath: '/workspace', readOnly: false }],
    });
    // The install-time permission seed of a new install.
    expect(app.permissions.tools['add-node']).toBe('allow');

    const mcaService = new McaService(db);
    const ctx = { userId: OWNER } as Any;

    // Uninstall: refused, through the service and through the action.
    expect(await mcaService.deleteApp(app.appId, OWNER)).toEqual({ success: false, error: 'The Tasks app cannot be uninstalled' });
    expect((await refusal(() => createUninstallAppHandler(mcaService)(ctx, { appId: app.appId }))).code).toBe('UNINSTALL_APP_ERROR');

    // Hidden from the other members (personal scope): refused.
    expect((await refusal(() => createSetScopeHandler(mcaService)(ctx, { appId: app.appId, scope: 'personal' }))).code).toBe('TASKS_APP_REQUIRED');

    // Disabled, or made an app that can be uninstalled: refused.
    expect((await refusal(() => mcaService.updateMcaAvailability(TASKS_MCA_ID, { enabled: false }))).message).toBe('TASKS_APP_REQUIRED');
    expect((await refusal(() => mcaService.updateMcaAvailability(TASKS_MCA_ID, { system: false }))).message).toBe('TASKS_APP_REQUIRED');

    // Nothing changed.
    expect(await tasksApps(workspace.workspaceId)).toEqual([app]);
    expect(await db.collection('mca_catalog').findOne({ mcaId: TASKS_MCA_ID })).toMatchObject({ availability: { enabled: true, system: true } });
  });

  it('[UTT-AC-35] after the migration every workspace has the Tasks app installed and active, one without a board or the app included; a second run installs nothing', async () => {
    expect(MIGRATIONS.map((m) => m.name)).toContain('20261126_004_tasks_app_everywhere');
    await db.collection('workspaces').insertMany([
      { workspaceId: 'ws_has_it', ownerId: OWNER, name: 'Has it', status: 'active', volumeId: 'vol_a' },
      { workspaceId: 'ws_disabled', ownerId: OWNER, name: 'Disabled', status: 'active', volumeId: 'vol_b' },
      { workspaceId: 'ws_nothing', ownerId: 'user_other', name: 'Nothing', status: 'active', volumeId: 'vol_c' },
    ]);
    const kept = { appId: 'app_kept', mcaId: TASKS_MCA_ID, ownerId: 'ws_has_it', ownerType: 'workspace', installedBy: OWNER, scope: 'shared', name: 'todo-list', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
    await db.collection('apps').insertMany([
      { ...kept },
      { ...kept, appId: 'app_off', ownerId: 'ws_disabled', status: 'disabled' },
      // Another app of the same name does not count, and its name is not reused.
      { appId: 'app_other', mcaId: 'mca.teros.memory', ownerId: 'ws_nothing', ownerType: 'workspace', installedBy: 'user_other', scope: 'shared', name: 'todo-list', status: 'active' },
    ]);

    await migration.up(db);

    expect(await tasksApps('ws_has_it')).toEqual([kept]);
    const [reactivated] = await tasksApps('ws_disabled');
    expect(reactivated).toMatchObject({ appId: 'app_off', status: 'active' });
    const installed = await tasksApps('ws_nothing');
    expect(installed).toHaveLength(1);
    expect(installed[0]).toMatchObject({ installedBy: 'user_other', scope: 'shared', status: 'active', name: 'todo-list-2', volumes: [{ volumeId: 'vol_c', mountPath: '/workspace', readOnly: false }] });

    const before = JSON.stringify(await db.collection('apps').find({}).sort({ appId: 1 }).toArray());
    await migration.up(db);
    expect(JSON.stringify(await db.collection('apps').find({}).sort({ appId: 1 }).toArray())).toBe(before);
  });
});
