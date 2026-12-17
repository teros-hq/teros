/**
 * The catalogue sync that runs on every deploy keeps Station apps
 * (AASTN-REQ-18): their entries come from the backend's Station discovery,
 * not from a manifest, so they, their installations (a moved MCA's
 * replacement) and the agents' grants are not orphans.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { isStationCatalogEntry, syncMcas } from '../../src/scripts/sync-mcas';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_sync_station_apps_test_${Date.now()}`;
const WS = 'ws_sync_station_1';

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

const entry = (mcaId: string, runtime?: Record<string, unknown>) => ({
  mcaId,
  name: mcaId,
  status: 'active',
  availability: { enabled: true, hidden: true, system: false, multi: true, role: 'user' },
  ...(runtime ? { runtime } : {}),
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
});

describe('sync-mcas and Station apps', () => {
  it('tells a Station catalog entry from a manifest one', () => {
    expect(isStationCatalogEntry(entry('app.teros.datetime', { transport: 'agent-apps' }))).toBe(true);
    expect(isStationCatalogEntry(entry('mca.teros.gone'))).toBe(false);
    expect(isStationCatalogEntry(entry('mca.teros.gone', { transport: 'stdio' }))).toBe(false);
  });

  it('[AASTN-REQ-18] keeps a Station app, its installation and grants; still drops a real orphan', async () => {
    await db.collection('mca_catalog').insertMany([
      entry('app.teros.datetime', { transport: 'agent-apps', stationId: 'default', stationUrl: 'http://127.0.0.1:1' }),
      entry('mca.teros.gone-for-good'),
    ]);
    await db.collection('apps').insertMany([
      { appId: 'app_replacement', mcaId: 'app.teros.datetime', ownerId: WS, ownerType: 'workspace', name: 'datetime', status: 'active' },
      { appId: 'app_orphan', mcaId: 'mca.teros.gone-for-good', ownerId: WS, ownerType: 'workspace', name: 'gone', status: 'active' },
    ]);
    await db.collection('agent_app_access').insertMany([
      { appId: 'app_replacement', agentId: 'agent_1', grantedBy: 'system' },
      { appId: 'app_orphan', agentId: 'agent_1', grantedBy: 'system' },
    ]);

    const report = await syncMcas(false, db, { onInvalid: 'collect' });

    expect(report?.removed).toEqual(['mca.teros.gone-for-good']);
    expect(await db.collection('mca_catalog').countDocuments({ mcaId: 'app.teros.datetime' })).toBe(1);
    expect(await db.collection('apps').countDocuments({ appId: 'app_replacement' })).toBe(1);
    expect(await db.collection('agent_app_access').countDocuments({ appId: 'app_replacement' })).toBe(1);
    expect(await db.collection('mca_catalog').countDocuments({ mcaId: 'mca.teros.gone-for-good' })).toBe(0);
    expect(await db.collection('apps').countDocuments({ appId: 'app_orphan' })).toBe(0);
    expect(await db.collection('agent_app_access').countDocuments({ appId: 'app_orphan' })).toBe(0);
  }, 120_000);
});
