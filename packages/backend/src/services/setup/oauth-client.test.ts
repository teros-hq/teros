import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setInstallSettingsSource } from '../../secrets/install-settings';
import { SecretsManager } from '../../secrets/secrets-manager';
import type { McpCatalogEntry } from '../../types/database';
import { InstallSettingsStore } from './install-settings-store';
import { SetupService } from './setup-service';

let base: string;

function google(mcaId: string, name: string, keys: string[]): McpCatalogEntry {
  return {
    mcaId,
    name,
    description: '',
    execution: { command: 'node', args: [] },
    availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
    auth: { type: 'oauth2', provider: 'google' },
    systemSecrets: keys,
    tools: [],
    category: 'productivity',
  } as McpCatalogEntry;
}

const CATALOG = [
  google('mca.google.gmail', 'Gmail', ['CLIENT_ID', 'CLIENT_SECRET', 'REDIRECT_URIS']),
  google('mca.google.drive', 'Drive', ['CLIENT_ID', 'CLIENT_SECRET']),
];

function fakeDb() {
  const rows = new Map<string, any>();
  const coll = {
    find: () => ({ toArray: async () => [...rows.values()], sort: () => ({ toArray: async () => [] }) }),
    countDocuments: async () => 1,
    updateOne: async (q: { _id: string }, u: { $set: Record<string, any> }) => {
      rows.set(q._id, { _id: q._id, ...u.$set });
    },
    deleteOne: async (q: { _id: string }) => {
      rows.delete(q._id);
    },
  };
  return { collection: () => coll } as any;
}

async function setup() {
  const db = fakeDb();
  const store = new InstallSettingsStore(db, () => key);
  const key = randomBytes(32);
  await store.load();
  setInstallSettingsSource(store);
  const sm = new SecretsManager(base);
  await sm.load();
  const service = new SetupService({
    db,
    secretsManager: sm,
    store,
    edition: () => 'self-hosted',
    probeRuntime: async () => ({ ok: true }),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    backgroundReady: async () => false,
    listCatalog: async () => CATALOG,
    getCatalogEntry: async (id) => CATALOG.find((e) => e.mcaId === id) ?? null,
  });
  return { service, sm };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-oauth-'));
});

afterEach(() => {
  setInstallSettingsSource(null);
  rmSync(base, { recursive: true, force: true });
});

describe('one OAuth client per provider', () => {
  test('the apps of a provider are one row, and one saved client serves them all', async () => {
    const { service, sm } = await setup();
    let row = (await service.status('u1', true)).requirements.find((r) => r.id === 'oauth.google')!;
    expect(row).toMatchObject({ title: 'Google apps', state: 'missing', usedBy: ['Drive', 'Gmail'], editable: true });
    expect(row.fields?.map((f) => f.key)).toEqual(['REDIRECT_URI', 'CLIENT_ID', 'CLIENT_SECRET']);
    expect((await service.appGate({ mcaId: 'mca.google.drive' }))?.missing[0]).toMatchObject({
      id: 'oauth.google',
      where: 'Agent Apps > Drive',
    });

    await service.save(
      'oauth.google',
      { REDIRECT_URI: 'http://localhost:10001/auth/mca/callback', CLIENT_ID: 'cid.apps.googleusercontent.com', CLIENT_SECRET: 's3' },
      'u1',
    );
    expect(sm.mca('mca.google.gmail')).toEqual({
      CLIENT_ID: 'cid.apps.googleusercontent.com',
      CLIENT_SECRET: 's3',
      REDIRECT_URIS: '["http://localhost:10001/auth/mca/callback"]',
    });
    expect(sm.getMcaFresh('mca.google.drive')).toEqual({ CLIENT_ID: 'cid.apps.googleusercontent.com', CLIENT_SECRET: 's3' });
    row = (await service.status('u1', true)).requirements.find((r) => r.id === 'oauth.google')!;
    expect(row).toMatchObject({ state: 'ready', source: 'product' });
    expect(await service.appGate({ mcaId: 'mca.google.gmail' })).toBeNull();
  });

  test("an app's own file still wins over the shared client", async () => {
    mkdirSync(join(base, 'mcas', 'mca.google.drive'), { recursive: true });
    writeFileSync(join(base, 'mcas', 'mca.google.drive', 'credentials.json'), JSON.stringify({ CLIENT_ID: 'file', CLIENT_SECRET: 'f' }));
    const { service, sm } = await setup();
    await service.save('oauth.google', { REDIRECT_URI: 'x', CLIENT_ID: 'shared', CLIENT_SECRET: 's' }, 'u1');
    expect(sm.mca('mca.google.drive')).toEqual({ CLIENT_ID: 'file', CLIENT_SECRET: 'f' });
    expect(sm.mca('mca.google.gmail')?.CLIENT_ID).toBe('shared');
  });
});
