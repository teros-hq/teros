/**
 * A Station app has no personal scope (AASTN-REQ-9).
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { type Db, MongoClient } from 'mongodb';
import { McaService, STATION_APP_SHARED } from '../../src/services/mca-service';
import { setStationAccess, type StationAccess } from '../../src/services/station-access';

const WS = 'work_scope';
const USER = 'user_pablo';

let client: MongoClient;
let db: Db;
let mcaService: McaService;

beforeAll(async () => {
  client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017');
  await client.connect();
  db = client.db(`teros_test_aastn_scope_${Date.now()}_${randomBytes(3).toString('hex')}`);
  for (const mcaId of ['app.hello', 'mca.teros.local']) {
    await db.collection('mca_catalog').insertOne({
      mcaId,
      name: mcaId,
      tools: [],
      availability: { enabled: true, multi: true, role: 'user' },
    });
  }
  // A Station serves app.hello only.
  setStationAccess({ servesApp: (mcaId: string) => mcaId === 'app.hello' } as StationAccess);
  mcaService = new McaService(db, {
    workspaceService: {
      canWrite: async () => true,
      getWorkspace: async () => ({ workspaceId: WS, volumeId: 'vol_scope' }),
    } as any,
  });
});

afterAll(async () => {
  setStationAccess(null);
  await db.dropDatabase();
  await client.close();
});

describe('AASTN — one installation per person for a personal account', () => {
  it('[AASTN-AC-13] installing a Station app gives it the shared scope and refuses the personal one; a second installation under another name is its own', async () => {
    const pablo = await mcaService.createWorkspaceApp(WS, 'app.hello', 'hello-pablo', USER);
    const marius = await mcaService.createWorkspaceApp(WS, 'app.hello', 'hello-marius', 'user_marius');
    expect(pablo.scope).toBe('shared');
    expect(marius.scope).toBe('shared');
    expect(pablo.appId).not.toBe(marius.appId);

    await expect(mcaService.setAppScope(pablo.appId, USER, 'personal')).rejects.toThrow(STATION_APP_SHARED);
    expect((await db.collection('apps').findOne({ appId: pablo.appId }))?.scope).toBe('shared');
  });

  it('an app no Station serves is still installed personal (MUW-REQ-10/11)', async () => {
    const local = await mcaService.createWorkspaceApp(WS, 'mca.teros.local', 'local-1', USER);
    expect(local.scope).toBe('personal');
  });
});
