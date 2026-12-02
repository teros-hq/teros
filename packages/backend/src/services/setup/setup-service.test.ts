import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { APP_NOT_CONFIGURED, parseAppNotConfigured, type Requirement } from '@teros/shared';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SecretsManager } from '../../secrets/secrets-manager';
import type { McpCatalogEntry } from '../../types/database';
import { SetupService } from './setup-service';

let base: string;

function writeSystem(name: string, value: unknown) {
  mkdirSync(join(base, 'system'), { recursive: true });
  writeFileSync(join(base, 'system', `${name}.json`), JSON.stringify(value));
}

function writeMca(mcaId: string, value: unknown) {
  mkdirSync(join(base, 'mcas', mcaId), { recursive: true });
  writeFileSync(join(base, 'mcas', mcaId, 'credentials.json'), JSON.stringify(value));
}

function entry(partial: Partial<McpCatalogEntry> & { mcaId: string; name: string }): McpCatalogEntry {
  return {
    description: '',
    execution: { command: 'node', args: [] },
    availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
    tools: [],
    category: 'productivity',
    ...partial,
  } as McpCatalogEntry;
}

const GMAIL = entry({
  mcaId: 'mca.google.gmail',
  name: 'Gmail',
  auth: { type: 'oauth2', provider: 'google' },
  systemSecrets: ['CLIENT_ID', 'CLIENT_SECRET'],
  userSecrets: ['ACCESS_TOKEN'],
});
const PERPLEXITY = entry({
  mcaId: 'mca.perplexity',
  name: 'Perplexity',
  auth: { type: 'apikey' },
  systemSecrets: ['APIKEY'],
});
const TWILIO = entry({
  mcaId: 'mca.twilio',
  name: 'Twilio',
  auth: { type: 'apikey' },
  systemSecrets: ['ACCOUNT_SID', 'AUTH_TOKEN'],
  userSecrets: ['ACCOUNT_SID', 'AUTH_TOKEN'],
});
const ADMIN = entry({ mcaId: 'mca.teros.admin', name: 'Teros Admin', systemSecrets: ['ADMIN_API_URL'] });
const MEMORY = entry({ mcaId: 'mca.teros.memory', name: 'Memory', auth: { type: 'apikey' }, systemSecrets: ['qdrantUrl'] });
const DISABLED = entry({
  mcaId: 'mca.sentry',
  name: 'Sentry',
  auth: { type: 'apikey' },
  systemSecrets: ['APIKEY'],
  availability: { enabled: false, multi: false, system: false, hidden: false, role: 'user' },
});
const CATALOG = [GMAIL, PERPLEXITY, TWILIO, ADMIN, MEMORY, DISABLED];

function fakeDb(activeProviders: number) {
  return {
    collection: (name: string) => ({
      countDocuments: async () => (name === 'user_providers' ? activeProviders : 0),
      find: () => ({ toArray: async () => CATALOG, sort: () => ({ toArray: async () => [] }) }),
      findOne: async (q: { mcaId: string }) => CATALOG.find((e) => e.mcaId === q.mcaId) ?? null,
    }),
  } as any;
}

async function service(
  opts: { providers?: number; edition?: 'cloud' | 'self-hosted'; runtimeOk?: boolean; background?: { ready: boolean; provider?: string; model?: string } } = {},
) {
  const sm = new SecretsManager(base);
  await sm.load();
  return new SetupService({
    db: fakeDb(opts.providers ?? 0),
    secretsManager: sm,
    edition: () => opts.edition ?? 'self-hosted',
    probeRuntime: async () => ({ ok: opts.runtimeOk ?? true }),
    signInMethods: () => ({ password: true, google: false, github: true, microsoft: false }),
    backgroundReady: async () => opts.background ?? false,
    fetchImpl: memoryEndpoints(1536),
  });
}

function memoryEndpoints(dimensions: number) {
  return (async (url: string) => {
    if (String(url).endsWith('/collections')) return Response.json({ result: { collections: [] } });
    if (String(url).endsWith('/embeddings')) return Response.json({ data: [{ embedding: new Array(dimensions).fill(0) }] });
    return new Response('{}', { status: 404 });
  }) as any;
}

function byId(reqs: Requirement[], id: string) {
  const r = reqs.find((x) => x.id === id);
  if (!r) throw new Error(`no requirement ${id}`);
  return r;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-setup-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('setup.status on a fresh install', () => {
  test('lists every feature with its level, state and reason', async () => {
    const s = await service();
    const status = await s.status('u1', true);
    const r = status.requirements;
    expect(byId(r, 'model.default')).toMatchObject({ level: 'required', who: 'person', state: 'missing', reason: { code: 'no_provider' } });
    expect(byId(r, 'model.background')).toMatchObject({ level: 'recommended', state: 'missing' });
    expect(byId(r, 'memory')).toMatchObject({ level: 'recommended', state: 'missing', source: 'none', reason: { code: 'memory_not_set' } });
    expect(byId(r, 'voice.notes')).toMatchObject({ level: 'recommended', state: 'missing', reason: { code: 'voice_no_provider' } });
    expect(byId(r, 'apps.runtime')).toMatchObject({ level: 'recommended', state: 'ready' });
    expect(byId(r, 'email')).toMatchObject({ level: 'optional', state: 'missing' });
    expect(byId(r, 'signin.github')).toMatchObject({ level: 'optional', state: 'ready' });
    expect(byId(r, 'signin.google')).toMatchObject({ state: 'missing' });
    expect(status.summary).toMatchObject({ ready: 1, total: 5, pendingRecommended: 3 });
    expect(status.summary.sections).toEqual({
      required: { total: 1, ready: 0, missing: ['model.default'], broken: [] },
      recommended: { total: 2, ready: 0, missing: ['memory', 'voice.notes'], broken: [] },
      team: { total: 1, ready: 0, missing: ['email'], broken: [] },
      system: { total: 1, ready: 1, missing: [], broken: [] },
    });
    expect(status.capabilities).toEqual({ voiceNotes: false, memory: false, email: false, backgroundModel: false });
  });

  test('apps: only enabled apps with operator secrets and an auth type, memory excluded', async () => {
    const s = await service();
    const apps = (await s.status('u1', true)).requirements.filter((r) => r.kind === 'app');
    expect(apps.map((a) => a.id)).toEqual(['oauth.google', 'app.mca.perplexity', 'app.mca.twilio']);
    expect(byId(apps, 'oauth.google').reason).toEqual({ code: 'app_oauth_client', params: { provider: 'Google' } });
    expect(byId(apps, 'oauth.google').usedBy).toEqual(['Gmail']);
    expect(byId(apps, 'app.mca.perplexity').reason).toEqual({ code: 'app_shared_key', params: { keys: 'APIKEY' } });
    expect(byId(apps, 'app.mca.twilio')).toMatchObject({ state: 'ready', reason: { code: 'app_own_key_optional' } });
    expect(apps.every((a) => a.level === 'optional' && a.who === 'operator')).toBe(true);
  });

  test('a non-admin gets only their own items', async () => {
    const s = await service({ providers: 1 });
    const status = await s.status('u2', false);
    expect(status.requirements.map((r) => r.id)).toEqual(['model.default']);
    expect(status.requirements[0].state).toBe('ready');
    expect(status.isAdmin).toBe(false);
  });

  test('the model row says which model and provider answer', async () => {
    const s = await service({ providers: 1, background: { ready: true, provider: 'MiniMax', model: 'MiniMax-M3' } });
    const r = (await s.status('u1', true)).requirements;
    expect(byId(r, 'model.default')).toMatchObject({ state: 'ready', detail: 'MiniMax · MiniMax-M3' });
  });

  test('runtime unreachable is broken with its detail', async () => {
    const s = await service({ runtimeOk: false });
    const r = byId((await s.status('u1', true)).requirements, 'apps.runtime');
    expect(r.state).toBe('broken');
    expect(r.reason?.code).toBe('runtime_unreachable');
  });
});

describe('checks read what the feature reads', () => {
  test('voice notes: provider without key, then with key', async () => {
    writeSystem('transcription', { provider: 'whisper' });
    let s = await service();
    expect(byId((await s.status('u1', true)).requirements, 'voice.notes')).toMatchObject({
      state: 'missing',
      reason: { code: 'voice_no_key', params: { provider: 'whisper' } },
      source: 'file',
    });
    writeSystem('openai', { apiKey: 'sk-test' });
    s = await service();
    const r = byId((await s.status('u1', true)).requirements, 'voice.notes');
    expect(r).toMatchObject({ state: 'ready', source: 'file', detail: 'Whisper · whisper-1' });
    expect(s.capabilities().voiceNotes).toBe(true);
  });

  test('memory, email and app secrets from files', async () => {
    writeMca('mca.teros.memory', { qdrantUrl: 'http://qdrant:6333', openaiApiKey: 'sk' });
    writeSystem('email', { resendApiKey: 're_x' });
    writeMca('mca.perplexity', { APIKEY: 'pplx' });
    const s = await service();
    const r = (await s.status('u1', true)).requirements;
    expect(byId(r, 'memory')).toMatchObject({ state: 'ready', source: 'file' });
    expect(byId(r, 'email')).toMatchObject({ source: 'file' });
    expect(byId(r, 'app.mca.perplexity')).toMatchObject({ state: 'ready', source: 'file', editable: false });
    expect(byId(r, 'oauth.google').editable).toBe(false);
  });

  test('cloud: nothing is editable', async () => {
    const s = await service({ edition: 'cloud' });
    const r = (await s.status('u1', true)).requirements;
    expect(r.every((x) => !x.editable)).toBe(true);
  });
});

describe('appGate', () => {
  test('an app without its operator secrets answers APP_NOT_CONFIGURED', async () => {
    const s = await service();
    const gate = await s.appGate({ mcaId: 'mca.google.gmail', appId: 'app_1', appName: 'Gmail' });
    expect(gate?.error).toBe(APP_NOT_CONFIGURED);
    expect(gate?.missing).toEqual([
      { id: 'oauth.google', title: 'OAuth client from Google', who: 'operator', where: 'Agent Apps > Gmail' },
    ]);
    expect(gate?.message).toContain('Gmail cannot run yet.');
    expect(gate?.message).toContain('Do not retry');
    expect(parseAppNotConfigured(JSON.stringify(gate))).toEqual(gate);
  });

  test('configured, no-auth and unknown apps pass', async () => {
    writeMca('mca.perplexity', { APIKEY: 'x' });
    const s = await service();
    expect(await s.appGate({ mcaId: 'mca.perplexity' })).toBeNull();
    expect(await s.appGate({ mcaId: 'mca.teros.admin' })).toBeNull();
    expect(await s.appGate({ mcaId: 'mca.nope' })).toBeNull();
  });

  test('a complete personal key replaces the shared one, a partial one does not', async () => {
    const s = await service();
    expect(await s.appGate({ mcaId: 'mca.twilio', userAuth: async () => ({ ACCOUNT_SID: 'a', AUTH_TOKEN: 'b' }) })).toBeNull();
    expect((await s.appGate({ mcaId: 'mca.twilio', userAuth: async () => ({ ACCOUNT_SID: 'a' }) }))?.error).toBe(
      APP_NOT_CONFIGURED,
    );
  });

  test('never gates on the cloud edition', async () => {
    const s = await service({ edition: 'cloud' });
    expect(await s.appGate({ mcaId: 'mca.google.gmail' })).toBeNull();
  });
});

describe('catalogSetup', () => {
  test('says what an app needs before install, and nothing on cloud or when configured', async () => {
    writeMca('mca.perplexity', { APIKEY: 'x' });
    const s = await service();
    expect(s.catalogSetup(GMAIL)).toEqual({
      state: 'missing',
      reason: { code: 'app_oauth_client', params: { provider: 'Google' } },
    });
    expect(s.catalogSetup(PERPLEXITY)).toBeNull();
    expect(s.catalogSetup(ADMIN)).toBeNull();
    expect(s.catalogSetup(TWILIO)).toBeNull();
    expect((await service({ edition: 'cloud' })).catalogSetup(GMAIL)).toBeNull();
  });
});
