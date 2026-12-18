/**
 * MongoDataStore against a real MongoDB (MONGODB_URI), one throwaway database
 * and one temporary directory per store.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dataStoreContract } from '@agentapps/station';
import { type Db, MongoClient } from 'mongodb';
import { MongoDataStore } from './mongo-data-store';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';

let client: MongoClient;
const databases: Db[] = [];
const directories: string[] = [];

interface Fixture {
  db: Db;
  store: MongoDataStore;
  /** Volume directory of each seeded Workspace. */
  volumes: Record<string, string>;
}

/** A fresh database with Teros workspaces and their volumes, and a store over it. */
async function fixture(workspaceIds: string[] = ['c']): Promise<Fixture> {
  const db = client.db(`aastn_data_${Date.now()}_${randomBytes(4).toString('hex')}`);
  databases.push(db);
  const dir = await mkdtemp(join(tmpdir(), 'aastn-data-'));
  directories.push(dir);
  const volumes: Record<string, string> = {};
  for (const workspaceId of workspaceIds) {
    const volumeId = `vol_${workspaceId}`;
    volumes[workspaceId] = join(dir, 'volumes', 'workspaces', volumeId);
    await db.collection('workspaces').insertOne({ workspaceId, name: workspaceId, volumeId });
    await db.collection('volumes').insertOne({ volumeId, hostPath: volumes[workspaceId] });
  }
  const store = new MongoDataStore(db, {
    objectStoragePath: join(dir, 'objects'),
    mountRoot: (workspaceId) => volumes[workspaceId] ?? null,
  });
  await store.ensureIndexes();
  return { db, store, volumes };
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

describe('MongoDataStore — agentapps Data Store contract', () => {
  for (const c of dataStoreContract) {
    it(`[AASTN-AC-3] ${c.name}`, () => c.run(async () => (await fixture()).store));
  }
});

describe('MongoDataStore in the Teros database', () => {
  const scope = { stationId: 'stn_teros', workspaceId: 'work_a', installationId: 'app_1' };

  it('keeps documents in agent_app_storage_* with workspaceId and _stationId', async () => {
    const { db, store } = await fixture(['work_a']);
    await store.documents.put(scope, 'notes', 'n1', { title: 'one' });
    const [doc] = await db.collection('agent_app_storage_notes').find().toArray();
    expect(doc).toMatchObject({
      title: 'one',
      workspaceId: 'work_a',
      _stationId: 'stn_teros',
      _installationId: 'app_1',
      _documentId: 'n1',
    });
    const indexes = await db.collection('agent_app_storage_notes').indexes();
    const unique = indexes.find((ix) => ix.unique);
    expect(Object.keys(unique?.key ?? {})[0]).toBe('workspaceId');
  });

  it('keeps Objects in agent_app_objects with workspaceId and _stationId', async () => {
    const { db, store } = await fixture(['work_a']);
    const objectId = `obj_${'a'.repeat(32)}`;
    await store.objects.put(
      scope,
      {
        objectId,
        url: `https://station.example.com/objects/${objectId}`,
        size: 2,
        contentType: 'text/plain',
        visibility: 'private',
        createdAt: new Date().toISOString(),
        workspaceId: 'work_a',
        installationId: 'app_1',
      },
      Buffer.from('hi'),
    );
    const doc = await db.collection('agent_app_objects').findOne({ objectId });
    expect(doc).toMatchObject({ workspaceId: 'work_a', _stationId: 'stn_teros' });
    expect((await store.objects.read('stn_teros', objectId))?.toString()).toBe('hi');
  });

  it('refuses workspaceId as a field of an app document, a patch or a filter', async () => {
    const { store } = await fixture(['work_a']);
    await expect(store.documents.put(scope, 'notes', 'n1', { workspaceId: 'work_b' })).rejects.toThrow(
      'reserved',
    );
    await store.documents.put(scope, 'notes', 'n1', { title: 'one' });
    await expect(store.documents.update(scope, 'notes', 'n1', { workspaceId: 'work_b' })).rejects.toThrow(
      'reserved',
    );
    await expect(
      store.documents.query(scope, 'notes', { filter: { workspaceId: 'work_b' } }),
    ).rejects.toThrow('reserved');
  });

  it('does not see documents the Station did not write', async () => {
    const { db, store } = await fixture(['work_a']);
    // As the protocol 1.0 storage routes write them: no _stationId, no workspaceId.
    await db
      .collection('agent_app_storage_notes')
      .insertOne({ _installationId: 'app_1', _documentId: 'n1', title: 'legacy' });
    expect(await store.documents.get(scope, 'notes', 'n1')).toBeNull();
    expect((await store.documents.query(scope, 'notes')).documents).toEqual([]);
  });

  it('pages a query with a cursor', async () => {
    const { store } = await fixture(['work_a']);
    for (let i = 0; i < 5; i++) await store.documents.put(scope, 'notes', `n${i}`, { i });
    const first = await store.documents.query(scope, 'notes', { limit: 2 });
    expect(first.documents).toEqual([{ i: 0 }, { i: 1 }]);
    const second = await store.documents.query(scope, 'notes', { limit: 2, cursor: first.nextCursor });
    expect(second.documents).toEqual([{ i: 2 }, { i: 3 }]);
    const third = await store.documents.query(scope, 'notes', { limit: 2, cursor: second.nextCursor });
    expect(third).toEqual({ documents: [{ i: 4 }] });
  });

  it('[AASTN-AC-5] a file written through the Volume in API mode is the file the workspace sees in its Teros volume', async () => {
    const { store, volumes } = await fixture(['work_a']);
    const written = await store.volume.writeFile(
      'work_a',
      'reports/today.txt',
      Buffer.from('from the app').toString('base64'),
    );
    expect(written.success).toBe(true);
    expect(await readFile(join(volumes.work_a, 'reports/today.txt'), 'utf8')).toBe('from the app');

    // And what the workspace writes in its volume, the app reads.
    await writeFile(join(volumes.work_a, 'from-teros.txt'), 'from Teros');
    const read = await store.volume.readFile('work_a', 'from-teros.txt');
    expect(Buffer.from(read.data?.data ?? '', 'base64').toString()).toBe('from Teros');

    // Mount mode hands over the same directory.
    expect(store.volume.mountPath('work_a')).toBe(volumes.work_a);
  });

  it('[AASTN-AC-12] an app of workspace A cannot read a document, Object or file of workspace B', async () => {
    const { store } = await fixture(['work_a', 'work_b']);
    const inA = { stationId: 'stn_teros', workspaceId: 'work_a', installationId: 'app_1' };
    const inB = { stationId: 'stn_teros', workspaceId: 'work_b', installationId: 'app_2' };
    // Same installation id in both, to rule out isolation by installation alone.
    const sameIdInA = { ...inA, installationId: 'app_2' };

    await store.documents.put(inB, 'notes', 'n1', { secret: 'of b' });
    expect(await store.documents.get(inA, 'notes', 'n1')).toBeNull();
    expect(await store.documents.get(sameIdInA, 'notes', 'n1')).toBeNull();
    expect((await store.documents.query(sameIdInA, 'notes')).documents).toEqual([]);
    expect(await store.documents.update(sameIdInA, 'notes', 'n1', { secret: 'x' })).toBeNull();
    await store.documents.delete(sameIdInA, 'notes', 'n1');
    expect(await store.documents.get(inB, 'notes', 'n1')).toEqual({ secret: 'of b' });

    const objectId = `obj_${'b'.repeat(32)}`;
    await store.objects.put(
      inB,
      {
        objectId,
        url: `https://station.example.com/objects/${objectId}`,
        size: 4,
        contentType: 'text/plain',
        visibility: 'private',
        createdAt: new Date().toISOString(),
        workspaceId: 'work_b',
        installationId: 'app_2',
      },
      Buffer.from('of b'),
    );
    expect(await store.objects.list(sameIdInA)).toEqual([]);
    expect(await store.objects.delete(sameIdInA, objectId)).toBe(false);

    await store.volume.writeFile('work_b', 'b.txt', Buffer.from('of b').toString('base64'));
    expect((await store.volume.readFile('work_a', 'b.txt')).success).toBe(false);
    expect((await store.volume.readFile('work_a', '../vol_work_b/b.txt')).errorCode).toBe(
      'INVALID_ARGUMENTS',
    );
  });
});
