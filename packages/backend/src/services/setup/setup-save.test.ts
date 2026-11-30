import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { isCloudEdition } from '@teros/shared';
import { randomBytes } from 'crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setInstallSettingsSource } from '../../secrets/install-settings';
import { SecretsManager } from '../../secrets/secrets-manager';
import { TranscriptionProviderFactory } from '../transcription/TranscriptionProviderFactory';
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

async function setup(opts: { edition?: 'cloud' | 'self-hosted' } = {}) {
  const key = randomBytes(32);
  const { rows, db } = fakeDb();
  const store = new InstallSettingsStore(db, () => key);
  await store.load();
  setInstallSettingsSource(store);
  const sm = new SecretsManager(base);
  await sm.load();
  const calls: string[] = [];
  const service = new SetupService({
    db,
    secretsManager: sm,
    store,
    edition: () => opts.edition ?? 'self-hosted',
    probeRuntime: async () => ({ ok: true }),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    backgroundReady: async () => false,
    listCatalog: async () => [],
    getCatalogEntry: async () => null,
    fetchImpl: (async (url: string) => {
      calls.push(String(url));
      if (String(url).endsWith('/embeddings')) return Response.json({ data: [{ embedding: new Array(1536).fill(0) }] });
      if (String(url).endsWith('/collections')) return Response.json({ result: { collections: [] } });
      return new Response('{}', { status: 200 });
    }) as any,
  });
  return { service, sm, store, rows, key, db, calls };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-save-'));
});

afterEach(() => {
  setInstallSettingsSource(null);
  rmSync(base, { recursive: true, force: true });
});

describe('settings saved in the product', () => {
  test.if(!isCloudEdition())('voice notes: save makes transcription ready with no restart, value encrypted at rest', async () => {
    const { service, sm, rows } = await setup();
    expect((await service.status('u1', true)).capabilities.voiceNotes).toBe(false);
    await service.save('voice.notes', { provider: 'whisper', baseUrl: 'http://stub:9000/v1', model: 'whisper-x', apiKey: 'sk-secret-1' }, 'u1');
    expect(TranscriptionProviderFactory.getDefaultProvider(sm)).toBe('whisper');
    const provider = TranscriptionProviderFactory.create(sm, { provider: 'whisper' }) as any;
    expect(provider.baseUrl).toBe('http://stub:9000/v1');
    const status = await service.status('u1', true);
    const voice = status.requirements.find((r) => r.id === 'voice.notes')!;
    expect(voice).toMatchObject({ state: 'ready', source: 'product', editable: true, detail: 'Whisper · whisper-x' });
    expect(voice.fields?.find((f) => f.key === 'apiKey')).toMatchObject({ isSet: true, secret: true });
    expect(voice.fields?.find((f) => f.key === 'apiKey')).not.toHaveProperty('value');
    expect(status.capabilities.voiceNotes).toBe(true);
    const raw = JSON.stringify([...rows.values()]);
    expect(raw).not.toContain('sk-secret-1');
    expect(raw).not.toContain('stub:9000');
  });

  test('a saved value survives a new store reading the same rows, and a wrong key cannot read it', async () => {
    const { service, db, key } = await setup();
    await service.save('memory', { service: 'openai', embeddingsBaseUrl: 'https://api.openai.com/v1', embeddingsModel: 'text-embedding-3-small', vectorSize: '1536', qdrantUrl: 'http://qdrant:6333', qdrantApiKey: 'none', openaiApiKey: 'sk-m' }, 'u1');
    const again = new InstallSettingsStore(db, () => key);
    await again.load();
    expect(again.get('mca', 'mca.teros.memory')).toMatchObject({ qdrantUrl: 'http://qdrant:6333', openaiApiKey: 'sk-m' });
    const wrong = new InstallSettingsStore(db, () => randomBytes(32));
    await wrong.load();
    expect(wrong.get('mca', 'mca.teros.memory')).toBeUndefined();
  });

  test('an empty secret keeps the saved one; missing required fields refuse', async () => {
    const { service, store } = await setup();
    await service.save('memory', { service: 'openai', embeddingsBaseUrl: 'https://api.openai.com/v1', embeddingsModel: 'text-embedding-3-small', vectorSize: '1536', qdrantUrl: 'http://q:6333', qdrantApiKey: 'none', openaiApiKey: 'sk-1' }, 'u1');
    await service.save('memory', { service: 'openai', embeddingsBaseUrl: 'https://api.openai.com/v1', embeddingsModel: 'text-embedding-3-small', vectorSize: '1536', qdrantUrl: 'http://q2:6333', qdrantApiKey: '', openaiApiKey: '' }, 'u1');
    expect(store.get('mca', 'mca.teros.memory')).toMatchObject({ qdrantUrl: 'http://q2:6333', openaiApiKey: 'sk-1' });
    await service.clear('memory');
    await expect(service.save('memory', { qdrantUrl: 'http://q:6333' }, 'u1')).rejects.toThrow('Missing');
  });

  test('a file wins: the row is read-only and save is refused', async () => {
    mkdirSync(join(base, 'system'), { recursive: true });
    writeFileSync(join(base, 'system', 'transcription.json'), JSON.stringify({ provider: 'whisper' }));
    const { service } = await setup();
    const voice = (await service.status('u1', true)).requirements.find((r) => r.id === 'voice.notes')!;
    expect(voice.source).toBe('file');
    expect(voice.editable).toBe(false);
    await expect(service.save('voice.notes', { apiKey: 'x' }, 'u1')).rejects.toThrow('set in a file');
  });

  test('cloud: nothing can be saved', async () => {
    const { service } = await setup({ edition: 'cloud' });
    await expect(service.save('memory', { qdrantUrl: 'x', openaiApiKey: 'y' }, 'u1')).rejects.toThrow('cannot be changed');
  });

  test('memory test calls Qdrant then the typed embeddings service with the typed values', async () => {
    const { service, calls } = await setup();
    const out = await service.test('memory', { service: 'openai', embeddingsBaseUrl: 'https://api.openai.com/v1', embeddingsModel: 'text-embedding-3-small', vectorSize: '1536', qdrantUrl: 'http://qdrant:6333/', qdrantApiKey: 'none', openaiApiKey: 'sk' });
    expect(out.ok).toBe(true);
    expect(calls.slice(0, 2)).toEqual(['http://qdrant:6333/collections', 'https://api.openai.com/v1/embeddings']);
    expect((await service.test('memory', { qdrantUrl: 'http://qdrant:6333' })).ok).toBe(false);
  });

  test('memory with Ollama stores no key and a wrong vector size fails the test', async () => {
    const { service, store } = await setup();
    const ollama = { service: 'ollama', embeddingsBaseUrl: 'http://host.docker.internal:11434/v1', embeddingsModel: 'nomic-embed-text', qdrantUrl: 'http://qdrant:6333', openaiApiKey: 'sk-typed-before' };
    const wrong = await service.test('memory', { ...ollama, vectorSize: '768' });
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toBe('The model nomic-embed-text returns 1536-dimension vectors, but the vector size says 768. Set the vector size to 1536.');
    expect((await service.test('memory', { ...ollama, vectorSize: 'abc' })).message).toContain('whole number');
    await service.save('memory', { ...ollama, vectorSize: '1536' }, 'u1');
    const stored = store.get('mca', 'mca.teros.memory') as Record<string, unknown>;
    expect(stored).toMatchObject({ embeddingsService: 'ollama', embeddingsModel: 'nomic-embed-text', vectorSize: 1536 });
    expect(stored).not.toHaveProperty('openaiApiKey');
    expect(stored).not.toHaveProperty('qdrantApiKey');
  });
});
