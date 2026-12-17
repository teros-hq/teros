import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import type { StationConfig } from './config';
import { servedApps } from './served-apps';
import { createTerosStation, type TerosStation } from './station';
import { terosHostKey } from './teros-host-keys';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-principal-key';
const WS = 'work_release';
const RELEASE_APP_IDS = ['app.company-os', 'app.hello', 'app.teros.core', 'app.teros.datetime', 'app.teros.guide'];

type Json = Record<string, unknown>;

let client: MongoClient;
let db: Db;
let dir: string;
let station: TerosStation;
let url: string;

async function send(type: string, fields: Json): Promise<Json> {
  const res = await fetch(`${url}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${terosHostKey(TOKEN, WS)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: `m_${randomBytes(4).toString('hex')}`, type, timestamp: new Date().toISOString(), version: '2.0', ...fields }),
  });
  return (await res.json()) as Json;
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(`aastn_release_${Date.now()}_${randomBytes(4).toString('hex')}`);
  dir = await mkdtemp(join(tmpdir(), 'aastn-release-'));
  await db.collection('workspaces').insertMany([{ workspaceId: 'work_home' }, { workspaceId: WS }]);
  const now = new Date().toISOString();
  await db.collection('apps').insertOne({
    appId: 'app_core',
    mcaId: 'app.teros.core',
    ownerId: WS,
    ownerType: 'workspace',
    name: 'teros-core',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  const config: StationConfig = {
    stationId: 'stn_release',
    publicUrl: 'https://station.example.com',
    host: '127.0.0.1',
    port: 0,
    apiKey: TOKEN,
    homeWorkspaceId: 'work_home',
    objectStoragePath: join(dir, 'objects'),
    backendUrl: 'http://127.0.0.1:9',
  };
  station = await createTerosStation({ config, db, encryptionKey: randomBytes(32), apps: await servedApps() });
  url = (await station.server.start(0, '127.0.0.1')).url;
});

afterAll(async () => {
  station?.directory.stop();
  await station?.server.stop();
  await db?.dropDatabase();
  await client?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('the 1.7.0 Station', () => {
  it('serves exactly its five apps', () => {
    expect([...station.server.appIds].sort()).toEqual(RELEASE_APP_IDS);
  });

  it('lists exactly its five apps to discovery (GET /apps)', async () => {
    const res = await fetch(`${url}/apps`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { apps: Array<{ id?: string; appId?: string; name?: string }> };
    expect(body.apps.map((a) => a.appId ?? a.id).sort()).toEqual(RELEASE_APP_IDS);
    expect(body.apps.find((a) => (a.appId ?? a.id) === 'app.teros.core')?.name).toBe('Teros Core for apps');
  });

  it('serves app.teros.core with its own tools only, none relayed to mca.teros.core', async () => {
    const opened = await send('session_open', { installationId: 'app_core', tenant: { userId: 'user_a', workspaceId: WS } });
    const listed = await send('list_tools', { sessionId: opened.sessionId });
    expect((listed.tools as Json[]).map((t) => t.name).sort()).toEqual(['list-agents', 'list-work']);
  });
});
