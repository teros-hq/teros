/**
 * MongoSecretStore against a real MongoDB (MONGODB_URI), one throwaway
 * database per run.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { secretStoreContract } from '@agentapps/station';
import { type Db, MongoClient } from 'mongodb';
import { MongoSecretStore } from './mongo-secret-store';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const KEY = randomBytes(32);

let client: MongoClient;
const databases: Db[] = [];

async function freshDb(): Promise<Db> {
  const db = client.db(`aastn_secrets_${Date.now()}_${randomBytes(4).toString('hex')}`);
  databases.push(db);
  return db;
}

async function freshStore(): Promise<MongoSecretStore> {
  const store = new MongoSecretStore(await freshDb(), KEY);
  await store.ensureIndexes();
  return store;
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI);
  await client.connect();
});

afterAll(async () => {
  for (const db of databases) await db.dropDatabase();
  await client.close();
});

describe('MongoSecretStore — agentapps Secret Store contract', () => {
  for (const c of secretStoreContract) {
    it(`[AASTN-AC-2] ${c.name}`, () => c.run(freshStore));
  }
});

describe('MongoSecretStore at rest', () => {
  it('[AASTN-AC-2] stored installation secrets are not readable as plain text in Mongo', async () => {
    const db = await freshDb();
    const store = new MongoSecretStore(db, KEY);
    await store.ensureIndexes();
    const scope = { stationId: 'stn_teros', workspaceId: 'work_a', installationId: 'app_1' };
    await store.setInstallationSecrets(scope, { ACCESS_TOKEN: 'plain-access-token-123' });
    await store.setLinkSigningSecret({ stationId: 'stn_teros' }, 'plain-link-secret-456');
    await store.setSystemSecrets(
      { stationId: 'stn_teros', appId: 'app.x' },
      { CLIENT_SECRET: 'plain-client-secret-789' },
    );

    const dump = JSON.stringify([
      await db.collection('agent_app_installation_secrets').find().toArray(),
      await db.collection('agent_app_station_secrets').find().toArray(),
    ]);
    for (const plain of [
      'plain-access-token-123',
      'plain-link-secret-456',
      'plain-client-secret-789',
      Buffer.from('plain-access-token-123').toString('hex'),
      Buffer.from('plain-access-token-123').toString('base64'),
    ]) {
      expect(dump).not.toContain(plain);
    }
    const [doc] = await db.collection('agent_app_installation_secrets').find().toArray();
    expect(doc.workspaceId).toBe('work_a');
    expect(doc._stationId).toBe('stn_teros');
    expect(await store.getInstallationSecrets(scope)).toEqual({
      ACCESS_TOKEN: 'plain-access-token-123',
    });
  });

  it('a secret moved to another Installation does not decrypt there', async () => {
    const db = await freshDb();
    const store = new MongoSecretStore(db, KEY);
    const one = { stationId: 'stn_teros', workspaceId: 'work_a', installationId: 'app_1' };
    const two = { stationId: 'stn_teros', workspaceId: 'work_a', installationId: 'app_2' };
    await store.setInstallationSecrets(one, { TOKEN: 't' });
    const [doc] = await db.collection('agent_app_installation_secrets').find().toArray();
    await db
      .collection('agent_app_installation_secrets')
      .insertOne({ ...two, _stationId: two.stationId, secrets: doc.secrets });
    await expect(store.getInstallationSecrets(two)).rejects.toThrow('Decryption failed');
  });

  it('without the Teros key nothing decrypts', async () => {
    const db = await freshDb();
    const scope = { stationId: 'stn_teros', workspaceId: 'work_a', installationId: 'app_1' };
    await new MongoSecretStore(db, KEY).setInstallationSecrets(scope, { TOKEN: 't' });
    await expect(
      new MongoSecretStore(db, randomBytes(32)).getInstallationSecrets(scope),
    ).rejects.toThrow('Decryption failed');
  });
});
