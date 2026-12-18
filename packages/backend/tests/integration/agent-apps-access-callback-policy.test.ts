/**
 * AASTN-REQ-6 — an agent given access to a Station app through the access
 * callback (the `core_grant-app-access` tool another agent calls) gets its
 * Policy before its first call; revoking it removes its Rules. Before, the
 * callback wrote `agent_app_access` only and every call then failed with
 * "has no Policy".
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { type Db, MongoClient } from 'mongodb';
import { handleAccessGrant, handleAccessRevoke } from '../../src/routes/mca-resources-handlers';
import { setStationAccess, type StationAccess } from '../../src/services/station-access';

const USER = 'user_pablo';
let client: MongoClient;
let db: Db;
const calls: string[] = [];

function fakeRes() {
  const r: any = { status: 0, body: undefined };
  r.writeHead = (s: number) => { r.status = s; };
  r.end = (b: string) => { r.body = JSON.parse(b); };
  return r;
}

beforeAll(async () => {
  client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017');
  await client.connect();
  db = client.db(`teros_test_aastn_cb_${Date.now()}_${randomBytes(3).toString('hex')}`);
  await db.collection('agents').insertOne({ agentId: 'agent_atlas', ownerId: USER, name: 'Atlas' });
  await db.collection('apps').insertMany([
    { appId: 'app_station', mcaId: 'app.company-os', ownerId: USER, ownerType: 'user', name: 'company-os' },
    { appId: 'app_local', mcaId: 'mca.teros.local', ownerId: USER, ownerType: 'user', name: 'local' },
  ]);
  setStationAccess({
    servesApp: (mcaId: string) => mcaId === 'app.company-os',
    ensureAgentPolicy: async (agentId: string, app: { appId: string }) => { calls.push(`ensure:${agentId}:${app.appId}`); },
    removeAgentInstallation: async (agentId: string, app: { appId: string }) => { calls.push(`remove:${agentId}:${app.appId}`); },
  } as unknown as StationAccess);
});

afterAll(async () => {
  setStationAccess(null);
  await db.dropDatabase();
  await client.close();
});

describe('AASTN-REQ-6 — access granted by the access callback', () => {
  it('(AASTN-REQ-6) granting a Station app creates the Policy before the access is saved', async () => {
    const res = fakeRes();
    await handleAccessGrant(res, { userId: USER, channelId: 'ch_1' } as any, db, { agentId: 'agent_atlas', appId: 'app_station' });
    expect(res.status).toBe(201);
    expect(calls).toContain('ensure:agent_atlas:app_station');
    expect(await db.collection('agent_app_access').countDocuments({ agentId: 'agent_atlas', appId: 'app_station' })).toBe(1);
  });

  it('(AASTN-REQ-6) an app no Station serves gets no Policy', async () => {
    const res = fakeRes();
    await handleAccessGrant(res, { userId: USER, channelId: 'ch_1' } as any, db, { agentId: 'agent_atlas', appId: 'app_local' });
    expect(res.status).toBe(201);
    expect(calls.some((c) => c.includes('app_local'))).toBe(false);
  });

  it('(AASTN-REQ-6) revoking a Station app removes the agent\'s Rules on it', async () => {
    const res = fakeRes();
    await handleAccessRevoke(res, { userId: USER, channelId: 'ch_1' } as any, db, 'agent_atlas', 'app_station');
    expect(res.status).toBe(200);
    expect(calls).toContain('remove:agent_atlas:app_station');
  });
});
