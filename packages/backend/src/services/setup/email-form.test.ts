import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { randomBytes } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setInstallSettingsSource } from '../../secrets/install-settings';
import { SecretsManager } from '../../secrets/secrets-manager';
import { emailSender, isEmailConfigured } from '../email-service';
import { InstallSettingsStore } from './install-settings-store';
import { SetupService } from './setup-service';

let base: string;
let savedFrom: string | undefined;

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

async function setup(answer: (url: string, init: RequestInit) => Response = () => Response.json({ id: 'm1' })) {
  const { rows, db } = fakeDb();
  const store = new InstallSettingsStore(db, () => randomBytes(32));
  await store.load();
  setInstallSettingsSource(store);
  const sm = new SecretsManager(base);
  await sm.load();
  const calls: Array<{ url: string; body: any; auth: string }> = [];
  const service = new SetupService({
    db,
    secretsManager: sm,
    store,
    edition: () => 'self-hosted',
    probeRuntime: async () => ({ ok: true }),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    backgroundReady: async () => false,
    listCatalog: async () => [],
    getCatalogEntry: async () => null,
    fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init.body)), auth: String((init.headers as any).authorization) });
      return answer(String(url), init);
    }) as any,
  });
  return { service, sm, rows, calls };
}

const VALUES = { resendApiKey: 're_test_1', fromEmail: 'teros@example.org', fromName: 'Our Teros' };

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-email-'));
  savedFrom = process.env.EMAIL_FROM;
  delete process.env.EMAIL_FROM;
});

afterEach(() => {
  setInstallSettingsSource(null);
  rmSync(base, { recursive: true, force: true });
  if (savedFrom === undefined) delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM = savedFrom;
});

describe('email row on a self-hosted Teros', () => {
  test('[SETUP-AC-1] has a form with the Resend key, the sender address and name, and says what stops without it', async () => {
    const { service } = await setup();
    const email = (await service.status('u1', true)).requirements.find((r) => r.id === 'email')!;
    expect(email).toMatchObject({ state: 'missing', editable: true, reason: { code: 'email_not_set' } });
    expect(email.fields?.map((f) => [f.key, f.secret, f.required])).toEqual([
      ['resendApiKey', true, true],
      ['fromEmail', false, true],
      ['fromName', false, false],
    ]);
    expect(email.fields?.find((f) => f.key === 'fromEmail')?.value).toBe('');
    expect(email).not.toHaveProperty('untestable');
  });

  test('[SETUP-AC-2] test sends a real message to the admin address through Resend', async () => {
    const { service, calls } = await setup();
    const out = await service.test('email', VALUES, 'admin@example.org');
    expect(out).toMatchObject({ ok: true, message: 'admin@example.org' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.resend.com/emails');
    expect(calls[0].auth).toBe('Bearer re_test_1');
    expect(calls[0].body).toMatchObject({ from: 'Our Teros <teros@example.org>', to: ['admin@example.org'] });
  });

  test('[SETUP-AC-2] test reports what Resend says when it refuses, and refuses a sender that is not an address', async () => {
    const refused = await setup(() => new Response('{"message":"The example.org domain is not verified"}', { status: 403 }));
    const out = await refused.service.test('email', VALUES, 'admin@example.org');
    expect(out.ok).toBe(false);
    expect(out.message).toContain('Resend answered HTTP 403');
    expect(out.message).toContain('not verified');
    const bad = await refused.service.test('email', { ...VALUES, fromEmail: 'teros' }, 'admin@example.org');
    expect(bad).toMatchObject({ ok: false });
    expect(bad.message).toContain('is not an email address');
  });

  test('[SETUP-AC-1] save makes email work at once with the saved sender; Teros never supplies its own address', async () => {
    const { service, sm, rows } = await setup();
    expect(isEmailConfigured(sm, 'self-hosted')).toBe(false);
    await service.save('email', VALUES, 'u1');
    expect(isEmailConfigured(sm, 'self-hosted')).toBe(true);
    expect(emailSender(sm, 'self-hosted')).toEqual({ fromEmail: 'teros@example.org', fromName: 'Our Teros' });
    expect(JSON.stringify([...rows.values()])).not.toContain('re_test_1');
    const status = await service.status('u1', true);
    expect(status.capabilities.email).toBe(true);
    expect(status.requirements.find((r) => r.id === 'email')).toMatchObject({
      state: 'ready',
      source: 'product',
      detail: 'Resend · Our Teros <teros@example.org>',
    });
  });

  test('[SETUP-AC-3] a key in the file without a sender is not working, and says so', async () => {
    mkdirSync(join(base, 'system'), { recursive: true });
    writeFileSync(join(base, 'system', 'email.json'), JSON.stringify({ resendApiKey: 're_file' }));
    const { service, sm } = await setup();
    expect(emailSender(sm, 'self-hosted')).toBeNull();
    expect(isEmailConfigured(sm, 'self-hosted')).toBe(false);
    const email = (await service.status('u1', true)).requirements.find((r) => r.id === 'email')!;
    expect(email).toMatchObject({ state: 'broken', source: 'file', reason: { code: 'email_no_sender' } });
    process.env.EMAIL_FROM = 'ops@example.org';
    expect(emailSender(sm, 'self-hosted')?.fromEmail).toBe('ops@example.org');
  });

  test('[SETUP-AC-3] cloud keeps its sender from the configuration', async () => {
    const { sm } = await setup();
    expect(emailSender(sm, 'cloud')?.fromEmail).toBe('hello@teros.ai');
  });
});
