/**
 * Where the Teros Station keeps its own data (AASTN-REQ-16), over a real
 * MongoDB (MONGODB_URI), throwaway databases.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Policy } from '@agentapps/protocol';
import { dataStoreContract } from '@agentapps/station';
import { type Db, MongoClient } from 'mongodb';
import { readStationConfig, STATION_DATABASE_ENV, STATION_ENV, type StationConfig } from './config';
import { KEYED_DOCUMENTS_COLLECTION, MongoDataStore } from './mongo-data-store';
import { createTerosStation } from './station';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-principal-key';
const HOME = 'work_home';
const STATION_ID = 'stn_teros_test';

const DIRECTORY = ['apps', 'volumes', 'workspaces'];
const STATION_OWNED = [
  'agent_app_installation_secrets',
  'agent_app_objects',
  'agent_app_station_policies',
  'agent_app_storage_notes',
  'agent_apps_bindings',
];

let client: MongoClient;
const databases: Db[] = [];
const directories: string[] = [];

function freshDb(prefix: string): Db {
  const db = client.db(`${prefix}_${Date.now()}_${randomBytes(4).toString('hex')}`);
  databases.push(db);
  return db;
}

async function collectionsOf(db: Db): Promise<string[]> {
  return (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).sort();
}

async function seedDirectory(db: Db, dir: string): Promise<void> {
  await db.collection('workspaces').insertOne({ workspaceId: HOME, name: HOME, volumeId: 'vol_home' });
  await db.collection('volumes').insertOne({ volumeId: 'vol_home', hostPath: join(dir, 'volumes', HOME) });
  const now = new Date().toISOString();
  await db.collection('apps').insertOne({
    appId: 'app_echo_1',
    mcaId: 'app.echo',
    ownerId: HOME,
    ownerType: 'workspace',
    installedBy: 'user_pablo',
    name: 'echo-pablo',
    scope: 'shared',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
}

async function runStation(kernel: Db, stationDb?: Db) {
  const dir = await mkdtemp(join(tmpdir(), 'aastn-db-'));
  directories.push(dir);
  await seedDirectory(kernel, dir);
  const config: StationConfig = {
    stationId: STATION_ID,
    publicUrl: 'https://station.example.com',
    host: '127.0.0.1',
    port: 0,
    apiKey: TOKEN,
    homeWorkspaceId: HOME,
    objectStoragePath: join(dir, 'objects'),
    backendUrl: 'http://127.0.0.1:9',
  };
  const station = await createTerosStation({
    config,
    db: kernel,
    ...(stationDb ? { stationDb } : {}),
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
  const { url } = await station.server.start(0, '127.0.0.1');
  try {
    const listed = await fetch(`${url}/installations`, { headers: { authorization: `Bearer ${TOKEN}` } });
    const { installations } = (await listed.json()) as { installations: Array<{ installationId: string }> };
    expect(installations.map((i) => i.installationId)).toEqual(['app_echo_1']);

    const secret = await fetch(`${url}/api/installations/app_echo_1/secrets`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ set: { API_KEY: 'key-of-pablo' } }),
    });
    expect(secret.status).toBe(200);

    const scope = { stationId: STATION_ID, workspaceId: HOME, installationId: 'app_echo_1' };
    await station.dataStore.documents.put(scope, 'notes', 'n1', { title: 'one' });
    const objectId = `obj_${'c'.repeat(32)}`;
    await station.dataStore.objects.put(
      scope,
      {
        objectId,
        url: `https://station.example.com/objects/${objectId}`,
        size: 2,
        contentType: 'text/plain',
        visibility: 'private',
        createdAt: new Date().toISOString(),
        workspaceId: HOME,
        installationId: 'app_echo_1',
      },
      Buffer.from('hi'),
    );
    await station.policies.put({ principalId: 'teros/agent_a', rules: [] } as unknown as Policy);
    station.bindings.set({
      installationId: 'app_echo_1',
      bindingName: 'agents',
      targetInstallationId: 'app_core',
      boundAt: new Date().toISOString(),
    });
    await station.bindings.flush();

    expect(station.directory.mountRoot(HOME)).toBe(join(dir, 'volumes', HOME));
    expect(await station.dataStore.documents.get(scope, 'notes', 'n1')).toEqual({ title: 'one' });
    expect((await station.dataStore.objects.read(STATION_ID, objectId))?.toString()).toBe('hi');
    expect(await station.secretStore.getInstallationSecrets(scope)).toEqual({ API_KEY: 'key-of-pablo' });
    return station;
  } finally {
    station.directory.stop();
    await station.server.stop();
  }
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI);
  await client.connect();
});

afterAll(async () => {
  for (const db of databases) await db.dropDatabase();
  for (const dir of directories) await rm(dir, { recursive: true, force: true });
  await client.close();
});

describe('AASTN-REQ-16 the Station database setting', () => {
  const COMPLETE = {
    [STATION_ENV.stationId]: STATION_ID,
    [STATION_ENV.publicUrl]: 'https://station.example.com',
    [STATION_ENV.host]: '127.0.0.1',
    [STATION_ENV.port]: '10031',
    [STATION_ENV.apiKey]: TOKEN,
    [STATION_ENV.homeWorkspaceId]: HOME,
    [STATION_ENV.objectStoragePath]: '/tmp/objects',
    [STATION_ENV.backendUrl]: 'http://backend:3000',
  };

  it('[AASTN-AC-26] unset or empty, the settings carry no Station database', () => {
    expect('stationDatabase' in readStationConfig(COMPLETE)).toBe(false);
    expect('stationDatabase' in readStationConfig({ ...COMPLETE, [STATION_DATABASE_ENV]: ' ' })).toBe(false);
  });

  it('[AASTN-AC-26] reads agentapps and refuses a name that is not a database name', () => {
    expect(readStationConfig({ ...COMPLETE, [STATION_DATABASE_ENV]: 'agentapps' }).stationDatabase).toBe(
      'agentapps',
    );
    for (const bad of ['agent.apps', 'a/b', 'a b', 'x'.repeat(64)]) {
      expect(() => readStationConfig({ ...COMPLETE, [STATION_DATABASE_ENV]: bad })).toThrow(STATION_DATABASE_ENV);
    }
  });

  it('[AASTN-AC-26] unset, every Station write lands in the Teros database in the old collections', async () => {
    const kernel = freshDb('aastn_kernel');
    await runStation(kernel);
    expect(await collectionsOf(kernel)).toEqual(
      [...DIRECTORY, ...STATION_OWNED, 'agent_app_station_secrets'].sort(),
    );
    const [doc] = await kernel.collection('agent_app_storage_notes').find().toArray();
    expect(doc).toMatchObject({ title: 'one', workspaceId: HOME, _installationId: 'app_echo_1', _documentId: 'n1' });
  });

  it('[AASTN-AC-27] set, Station writes land only in its database, the directory is still read from Teros', async () => {
    const kernel = freshDb('aastn_kernel');
    const own = freshDb('aastn_agentapps');
    await runStation(kernel, own);

    expect(await collectionsOf(kernel)).toEqual(DIRECTORY);
    expect(await collectionsOf(own)).toEqual(
      [
        'agent_app_installation_secrets',
        'agent_app_objects',
        'agent_app_station_policies',
        'agent_app_station_secrets',
        'agent_apps_bindings',
        KEYED_DOCUMENTS_COLLECTION,
      ].sort(),
    );
    expect(await own.collection('agent_app_station_policies').countDocuments({ principalId: 'teros/agent_a' })).toBe(1);
    expect(await own.collection('agent_apps_bindings').countDocuments({ installationId: 'app_echo_1' })).toBe(1);
    expect(await own.collection('agent_app_installation_secrets').countDocuments({ installationId: 'app_echo_1' })).toBe(1);
    expect(await own.collection('agent_app_objects').countDocuments({ installationId: 'app_echo_1' })).toBe(1);
  });

  it('[AASTN-AC-28] set, documents are one collection keyed {workspaceId, stationId, installationId, collection, id}', async () => {
    const kernel = freshDb('aastn_kernel');
    const own = freshDb('aastn_agentapps');
    await runStation(kernel, own);

    const docs = await own.collection(KEYED_DOCUMENTS_COLLECTION).find({}, { projection: { _id: 0, updatedAt: 0 } }).toArray();
    expect(docs as unknown[]).toEqual([
      {
        workspaceId: HOME,
        stationId: STATION_ID,
        installationId: 'app_echo_1',
        collection: 'notes',
        id: 'n1',
        data: { title: 'one' },
      },
    ]);
    const unique = (await own.collection(KEYED_DOCUMENTS_COLLECTION).indexes()).filter((ix) => ix.unique);
    expect(unique.map((ix) => ix.key)).toEqual([
      { workspaceId: 1, stationId: 1, installationId: 1, collection: 1, id: 1 },
    ]);
  });
});

describe('AASTN-REQ-16 keyed documents pass the agentapps Data Store contract', () => {
  for (const c of dataStoreContract) {
    it(`[AASTN-AC-28] ${c.name}`, () =>
      c.run(async () => {
        const kernel = freshDb('aastn_kernel');
        const dir = await mkdtemp(join(tmpdir(), 'aastn-db-'));
        directories.push(dir);
        await kernel.collection('workspaces').insertOne({ workspaceId: 'c', name: 'c', volumeId: 'vol_c' });
        await kernel.collection('volumes').insertOne({ volumeId: 'vol_c', hostPath: join(dir, 'vol_c') });
        const store = new MongoDataStore(kernel, {
          objectStoragePath: join(dir, 'objects'),
          mountRoot: (workspaceId) => (workspaceId === 'c' ? join(dir, 'vol_c') : null),
          stationDb: freshDb('aastn_agentapps'),
        });
        await store.ensureIndexes();
        return store;
      }));
  }

  it('[AASTN-NFR-1] keeps workspaces apart with the same installation id', async () => {
    const kernel = freshDb('aastn_kernel');
    const store = new MongoDataStore(kernel, {
      objectStoragePath: '/nonexistent',
      mountRoot: () => null,
      stationDb: freshDb('aastn_agentapps'),
    });
    await store.ensureIndexes();
    const inB = { stationId: STATION_ID, workspaceId: 'work_b', installationId: 'app_2' };
    const sameIdInA = { ...inB, workspaceId: 'work_a' };
    await store.documents.put(inB, 'notes', 'n1', { secret: 'of b' });
    expect(await store.documents.get(sameIdInA, 'notes', 'n1')).toBeNull();
    expect((await store.documents.query(sameIdInA, 'notes')).documents).toEqual([]);
    expect(await store.documents.update(sameIdInA, 'notes', 'n1', { secret: 'x' })).toBeNull();
    await store.documents.delete(sameIdInA, 'notes', 'n1');
    expect(await store.documents.get(inB, 'notes', 'n1')).toEqual({ secret: 'of b' });
    expect(await store.documents.update(inB, 'notes', 'n1', { more: 1 })).toEqual({ secret: 'of b', more: 1 });
    expect((await store.documents.query(inB, 'notes', { filter: { more: 1 } })).documents).toHaveLength(1);
  });
});
