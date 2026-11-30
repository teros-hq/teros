import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getGoogleAuth } from '../../auth/google-auth';
import { getMicrosoftAuth } from '../../auth/microsoft-auth';
import { _resetSignInMethodsForTests, getSignInMethods } from '../../auth/sign-in-methods';
import { applySocialSignIn } from '../../auth/social-sign-in-config';
import { setInstallSettingsSource } from '../../secrets/install-settings';
import { SecretsManager } from '../../secrets/secrets-manager';
import { InstallSettingsStore } from './install-settings-store';
import { SetupService } from './setup-service';

let base: string;

function fakeDb() {
  const rows = new Map<string, any>();
  const coll = {
    find: () => ({ toArray: async () => [...rows.values()], sort: () => ({ toArray: async () => [] }) }),
    findOne: async () => null,
    countDocuments: async () => 1,
    updateOne: async (q: { _id: string }, u: { $set: Record<string, any> }) => {
      rows.set(q._id, { _id: q._id, ...(rows.get(q._id) ?? {}), ...u.$set });
    },
    deleteOne: async (q: { _id: string }) => {
      rows.delete(q._id);
    },
  };
  return { rows, db: { collection: () => coll } as any };
}

async function setup() {
  const { rows, db } = fakeDb();
  const store = new InstallSettingsStore(db, () => randomBytes(32));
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
    backgroundReady: async () => false,
    listCatalog: async () => [],
    getCatalogEntry: async () => null,
  });
  return { service, sm, rows, db };
}

const GOOGLE = {
  REDIRECT_URI: 'https://teros.example.net:10001/auth/google/callback',
  CLIENT_ID: 'id-1.apps.googleusercontent.com',
  CLIENT_SECRET: 'secret-1',
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-signin-'));
  _resetSignInMethodsForTests();
});

afterEach(() => {
  setInstallSettingsSource(null);
  rmSync(base, { recursive: true, force: true });
  _resetSignInMethodsForTests();
});

describe('sign-in rows on a self-hosted Teros', () => {
  test('[SETUP-AC-5] each provider row has a form: redirect address, client id and secret (Microsoft also a tenant)', async () => {
    const { service } = await setup();
    const rows = (await service.status('u1', true)).requirements;
    const google = rows.find((r) => r.id === 'signin.google')!;
    expect(google).toMatchObject({ state: 'missing', editable: true, untestable: true, source: 'none' });
    expect(google.fields?.map((f) => f.key)).toEqual(['REDIRECT_URI', 'CLIENT_ID', 'CLIENT_SECRET']);
    expect(rows.find((r) => r.id === 'signin.microsoft')!.fields?.map((f) => f.key)).toEqual([
      'REDIRECT_URI',
      'CLIENT_ID',
      'CLIENT_SECRET',
      'TENANT_ID',
    ]);
  });

  test('[SETUP-AC-6] save turns the button on at once with the redirect address given; remove turns it off', async () => {
    const { service, rows } = await setup();
    await service.save('signin.google', GOOGLE, 'u1');
    expect(getSignInMethods().google).toBe(true);
    expect((getGoogleAuth() as any).config.redirectUri).toBe(GOOGLE.REDIRECT_URI);
    expect(JSON.stringify([...rows.values()])).not.toContain('secret-1');
    const status = await service.status('u1', true);
    expect(status.requirements.find((r) => r.id === 'signin.google')).toMatchObject({ state: 'ready', source: 'product' });
    await service.clear('signin.google');
    expect(getSignInMethods().google).toBe(false);
    expect(getGoogleAuth()).toBeNull();
  });

  test('[SETUP-AC-6] a saved value is picked up when Teros starts', async () => {
    const { service, db, sm } = await setup();
    await service.save('signin.microsoft', { ...GOOGLE, REDIRECT_URI: 'http://localhost:10001/auth/microsoft/callback' }, 'u1');
    _resetSignInMethodsForTests();
    applySocialSignIn(db, sm, 3000);
    expect(getSignInMethods()).toMatchObject({ microsoft: true, google: false });
    expect((getMicrosoftAuth() as any).config.tenant).toBe('common');
  });

  test('[SETUP-AC-6] the file on the server wins for its provider, the others stay editable', async () => {
    mkdirSync(join(base, 'system'), { recursive: true });
    writeFileSync(join(base, 'system', 'oauth.json'), JSON.stringify({ github: { clientId: 'gh', clientSecret: 'gs' } }));
    const { service, db, sm } = await setup();
    applySocialSignIn(db, sm, 3000);
    const rows = (await service.status('u1', true)).requirements;
    expect(rows.find((r) => r.id === 'signin.github')).toMatchObject({ source: 'file', editable: false });
    expect(rows.find((r) => r.id === 'signin.google')).toMatchObject({ source: 'none', editable: true });
  });
});
