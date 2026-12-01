/**
 * Integration test: the Community Admin App reaches the agents of a system admin
 * with no install by hand (CADM-REQ-1). The catalogue entry is built from the
 * shipped manifest, so the test fails if the manifest stops making it a system app.
 *
 * Uses the ephemeral test MongoDB (MONGODB_URI, default :27019). Skips silently if
 * unreachable, except in CI.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type MCAManifest, validateMCAManifest } from '@teros/shared';
import { type Db, MongoClient } from 'mongodb';
import { manifestToCatalogEntry } from '../../src/scripts/sync-mcas';
import { McaService } from '../../src/services/mca-service';

const URI = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27019';
const DB_NAME = `teros_test_admin_community_${Date.now()}`;
const MCA_ID = 'mca.teros.admin.community';
const DIR = resolve(import.meta.dir, '../../../../mcas', MCA_ID);

let client: MongoClient;
let db: Db;
let mcaService: McaService;
let available = false;

async function hasApp(agentId: string, workspaceId: string): Promise<boolean> {
  const app = await db.collection('apps').findOne({ mcaId: MCA_ID, ownerId: workspaceId });
  if (!app) return false;
  return (await db.collection('agent_app_access').countDocuments({ agentId, appId: app.appId })) > 0;
}

beforeAll(async () => {
  try {
    client = await MongoClient.connect(URI, { serverSelectionTimeoutMS: 3000 });
    db = client.db(DB_NAME);
    available = true;
  } catch {
    console.warn('[admin community provisioning test] Mongo unreachable — skipping');
    if (process.env.CI) throw new Error('MongoDB is unreachable: in CI this suite must run, not skip');
    return;
  }

  const result = validateMCAManifest(JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')));
  expect(result.valid).toBe(true);
  const entry = manifestToCatalogEntry(result.manifest as MCAManifest, MCA_ID, [], [], [], undefined, 'self-hosted');
  await db.collection('mca_catalog').insertOne({ ...entry, mcaId: MCA_ID, status: 'active' });

  await db.collection('users').insertMany([
    { userId: 'u_admin', role: 'admin' },
    { userId: 'u_member', role: 'user' },
  ]);
  await db.collection('workspaces').insertMany([
    { workspaceId: 'work_admin', name: 'A', ownerId: 'u_admin', status: 'active' },
    { workspaceId: 'work_member', name: 'M', ownerId: 'u_member', status: 'active' },
  ]);
  await db.collection('agents').insertMany([
    { agentId: 'a_admin', ownerId: 'u_admin', workspaceId: 'work_admin', status: 'active' },
    { agentId: 'a_admin_2', ownerId: 'u_admin', workspaceId: 'work_admin', status: 'active' },
    { agentId: 'a_member', ownerId: 'u_member', workspaceId: 'work_member', status: 'active' },
  ]);

  mcaService = new McaService(db);
});

afterAll(async () => {
  if (available) {
    await db.dropDatabase();
    await client.close();
  }
});

describe('Community Admin App provisioning', () => {
  it('[CADM-AC-9] an agent of a system admin has the app with no install by hand', async () => {
    if (!available) return;
    await mcaService.ensureProvisionedApps('a_admin', 'work_admin');
    expect(await hasApp('a_admin', 'work_admin')).toBe(true);
  });

  it('[CADM-AC-9] an agent of a member who is not an admin does not get it', async () => {
    if (!available) return;
    await mcaService.ensureProvisionedApps('a_member', 'work_member');
    expect(await hasApp('a_member', 'work_member')).toBe(false);
  });

  it('[CADM-AC-9] turned off for one agent, that agent loses it and the other agents of the admin keep it', async () => {
    if (!available) return;
    await mcaService.ensureProvisionedApps('a_admin_2', 'work_admin');
    await db.collection('agents').updateOne({ agentId: 'a_admin_2' }, { $set: { disabledSystemApps: [MCA_ID] } });
    await mcaService.ensureProvisionedApps('a_admin_2', 'work_admin');
    await mcaService.ensureProvisionedApps('a_admin', 'work_admin');
    expect(await hasApp('a_admin_2', 'work_admin')).toBe(false);
    expect(await hasApp('a_admin', 'work_admin')).toBe(true);
  });

  it('[CADM-AC-9] when the owner stops being an admin, the agent loses it', async () => {
    if (!available) return;
    await db.collection('users').updateOne({ userId: 'u_admin' }, { $set: { role: 'user' } });
    await mcaService.ensureProvisionedApps('a_admin', 'work_admin');
    expect(await hasApp('a_admin', 'work_admin')).toBe(false);
  });
});
