/**
 * The Teros Station over a real MongoDB (MONGODB_URI, throwaway database),
 * listening on a free loopback port.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import type { StationConfig } from './config';
import { createTerosStation, type TerosStation } from './station';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-principal-key';
const HOME = 'work_home';

let client: MongoClient;
let db: Db;
let dir: string;
let station: TerosStation;
let url: string;

function app(appId: string, mcaId: string, ownerId: string, name: string) {
  const now = new Date().toISOString();
  return {
    appId,
    mcaId,
    ownerId,
    ownerType: 'workspace',
    installedBy: 'user_pablo',
    name,
    scope: 'shared',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
}

async function installations(): Promise<Array<Record<string, string>>> {
  const res = await fetch(`${url}/installations`, { headers: { authorization: `Bearer ${TOKEN}` } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { installations: Array<Record<string, string>> }).installations;
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(`aastn_station_${Date.now()}_${randomBytes(4).toString('hex')}`);
  dir = await mkdtemp(join(tmpdir(), 'aastn-station-'));
  for (const workspaceId of [HOME, 'work_other']) {
    await db.collection('workspaces').insertOne({ workspaceId, name: workspaceId, volumeId: `vol_${workspaceId}` });
    await db
      .collection('volumes')
      .insertOne({ volumeId: `vol_${workspaceId}`, hostPath: join(dir, 'volumes', workspaceId) });
  }
  const config: StationConfig = {
    stationId: 'stn_teros_test',
    publicUrl: 'https://station.example.com',
    host: '127.0.0.1',
    port: 0,
    apiKey: TOKEN,
    homeWorkspaceId: HOME,
    objectStoragePath: join(dir, 'objects'),
    backendUrl: 'http://127.0.0.1:9',
  };
  station = await createTerosStation({
    config,
    db,
    encryptionKey: randomBytes(32),
    apps: [
      {
        id: 'app.echo',
        version: '1.0.0',
        name: 'Echo',
        auth: { installationSecrets: ['API_KEY'] },
        factory: () => {},
      },
    ],
  });
  const info = await station.server.start(0, '127.0.0.1');
  url = info.url;
});

afterAll(async () => {
  station.directory.stop();
  await station.server.stop();
  await db.dropDatabase();
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Teros Station — installations and workspaces from Teros', () => {
  it('[AASTN-AC-6] an app installed in Teros is listed by GET /installations with no restart', async () => {
    expect(await installations()).toEqual([]);

    await db.collection('apps').insertOne(app('app_echo_1', 'app.echo', HOME, 'echo-pablo'));
    // An app no Station serves is not an Installation.
    await db.collection('apps').insertOne(app('app_mca_1', 'mca.teros.bash', HOME, 'bash'));

    expect(await installations()).toEqual([
      { installationId: 'app_echo_1', alias: 'echo-pablo', appId: 'app.echo', name: 'Echo' },
    ]);

    await db.collection('apps').deleteOne({ appId: 'app_echo_1' });
    expect(await installations()).toEqual([]);
  });

  it('keeps no Installation of its own: creating one through the Station is refused', async () => {
    const res = await fetch(`${url}/api/installations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ appId: 'app.echo', alias: 'echo-x' }),
    });
    expect(res.ok).toBe(false);
    expect(await db.collection('apps').countDocuments({ name: 'echo-x' })).toBe(0);
  });

  it('knows the Teros workspaces and cannot add one', async () => {
    await station.directory.refresh();
    expect(station.directory.workspaces.list()).toEqual(['work_other']);
    expect(() => station.directory.workspaces.add('work_new')).toThrow('created in Teros');
    expect(station.directory.mountRoot('work_other')).toBe(join(dir, 'volumes', 'work_other'));
  });

  it('[AASTN-AC-13] a second installation of the same app under another name has its own secrets', async () => {
    await db.collection('apps').insertMany([
      app('app_echo_p', 'app.echo', HOME, 'echo-pablo'),
      app('app_echo_m', 'app.echo', HOME, 'echo-marius'),
    ]);
    const listed = await installations();
    expect(listed.map((i) => i.alias).sort()).toEqual(['echo-marius', 'echo-pablo']);

    const setSecret = async (installationId: string, value: string) => {
      const res = await fetch(`${url}/api/installations/${installationId}/secrets`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ set: { API_KEY: value } }),
      });
      expect(res.status).toBe(200);
    };
    await setSecret('app_echo_p', 'key-of-pablo');
    await setSecret('app_echo_m', 'key-of-marius');

    const scope = (installationId: string) => ({
      stationId: 'stn_teros_test',
      workspaceId: HOME,
      installationId,
    });
    expect(await station.secretStore.getInstallationSecrets(scope('app_echo_p'))).toEqual({
      API_KEY: 'key-of-pablo',
    });
    expect(await station.secretStore.getInstallationSecrets(scope('app_echo_m'))).toEqual({
      API_KEY: 'key-of-marius',
    });
  });
});
