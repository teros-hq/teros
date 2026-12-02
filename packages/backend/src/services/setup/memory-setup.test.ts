import { describe, expect, test } from 'bun:test';
import { MemorySetup, type MemorySetupDeps, ollamaRoot, probeOllama } from './memory-setup';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function router(routes: Record<string, (init?: RequestInit) => Response | Promise<Response>>): typeof fetch {
  return (async (url: any, init?: RequestInit) => {
    const key = Object.keys(routes).find((k) => String(url).includes(k));
    if (!key) throw new Error('fetch failed');
    return routes[key](init);
  }) as any;
}

function build(fetchImpl: typeof fetch, over: Partial<MemorySetupDeps> = {}, stored?: Record<string, unknown>) {
  const saved: Array<Record<string, string>> = [];
  const deps: MemorySetupDeps = {
    setup: {
      test: async () => ({ ok: true, message: 'ready', ms: 5 }),
      save: async (_id, values) => {
        saved.push(values);
      },
      status: async () => ({ requirements: [] }) as any,
    },
    secretsManager: { mca: () => stored as any },
    accounts: async () => [],
    accountKey: async () => null,
    fetchImpl,
    inContainer: () => false,
    hostHasOllama: () => false,
    ...over,
  };
  return { memory: new MemorySetup(deps), saved };
}

const QDRANT = { '/collections': () => json({ result: { collections: [] } }) };

describe('ollama probe', () => {
  test('reachable with the model', async () => {
    const f = router({ '/api/tags': () => json({ models: [{ name: 'nomic-embed-text:latest' }] }) });
    const probe = await probeOllama('http://localhost:11434/v1', 'nomic-embed-text', f, { binaryFound: false, expected: false });
    expect(probe).toMatchObject({ state: 'ready', hasModel: true });
  });
  test('reachable without the model', async () => {
    const f = router({ '/api/tags': () => json({ models: [{ name: 'llama3:8b' }] }) });
    const probe = await probeOllama('http://localhost:11434/v1', 'nomic-embed-text', f, { binaryFound: false, expected: false });
    expect(probe).toMatchObject({ state: 'ready', hasModel: false });
  });
  test('not answering and no binary: missing', async () => {
    const probe = await probeOllama('http://localhost:11434/v1', 'm', router({}), { binaryFound: false, expected: false });
    expect(probe.state).toBe('missing');
  });
  test('not answering with the binary or a saved setup: unreachable', async () => {
    expect((await probeOllama('u', 'm', router({}), { binaryFound: true, expected: false })).state).toBe('unreachable');
    expect((await probeOllama('u', 'm', router({}), { binaryFound: false, expected: true })).state).toBe('unreachable');
  });
  test('strips the /v1 suffix', () => {
    expect(ollamaRoot('http://h:11434/v1/')).toBe('http://h:11434');
  });
});

describe('pull', () => {
  test('streams progress and finishes', async () => {
    const lines = [
      { status: 'pulling manifest' },
      { status: 'pulling abc', digest: 'abc', total: 100, completed: 40 },
      { status: 'pulling abc', digest: 'abc', total: 100, completed: 100 },
      { status: 'success' },
    ];
    const f = router({ '/api/pull': () => new Response(lines.map((l) => JSON.stringify(l)).join('\n') + '\n') });
    const { memory } = build(f);
    expect(memory.pull({}).state).toBe('running');
    await new Promise((r) => setTimeout(r, 30));
    expect(memory.pullStatus()).toMatchObject({ state: 'done', totalBytes: 100, completedBytes: 100 });
  });
  test('reports an Ollama error', async () => {
    const f = router({ '/api/pull': () => new Response(JSON.stringify({ error: 'no space left' }) + '\n') });
    const { memory } = build(f);
    memory.pull({});
    await new Promise((r) => setTimeout(r, 30));
    expect(memory.pullStatus()).toMatchObject({ state: 'failed', error: 'no space left' });
  });
});

describe('activate', () => {
  const embeddings = (size: number) => ({ '/embeddings': () => json({ data: [{ embedding: new Array(size).fill(0) }] }) });

  test('ollama: detects the size, tests and saves', async () => {
    const { memory, saved } = build(router({ ...embeddings(768), ...QDRANT }));
    const out = await memory.activate('u1', { service: 'ollama' });
    expect(out.ok).toBe(true);
    expect(saved[0]).toMatchObject({ service: 'ollama', embeddingsModel: 'nomic-embed-text', vectorSize: '768' });
  });

  test('ollama: missing model is reported and nothing is saved', async () => {
    const { memory, saved } = build(router({ '/embeddings': () => json({ error: { message: 'model not found' } }, 404) }));
    const out = await memory.activate('u1', { service: 'ollama' });
    expect(out).toMatchObject({ ok: false, code: 'model_missing', detail: '404' });
    expect(saved).toHaveLength(0);
  });

  test('online: a rejected key keeps the technical detail', async () => {
    const account = { providerId: 'p1', userId: 'u1', providerType: 'openai', displayName: 'OpenAI', status: 'active', hasSecrets: true };
    const { memory, saved } = build(
      router({ '/embeddings': () => json({ error: { code: 'invalid_api_key', message: 'bad key' } }, 401) }),
      { accounts: async () => [account], accountKey: async () => 'sk-test' },
    );
    const out = await memory.activate('u1', { service: 'openai', accountId: 'p1' });
    expect(out).toMatchObject({ ok: false, code: 'rejected_key', detail: '401 · invalid_api_key' });
    expect(saved).toHaveLength(0);
  });

  test('online: account key is used, size comes from the service', async () => {
    const account = { providerId: 'p1', userId: 'u1', providerType: 'openai', displayName: 'OpenAI', status: 'active', hasSecrets: true };
    let auth = '';
    const { memory, saved } = build(
      router({
        ...QDRANT,
        '/embeddings': (init) => {
          auth = String((init?.headers as any).authorization);
          return json({ data: [{ embedding: new Array(1536).fill(0) }] });
        },
      }),
      { accounts: async () => [account], accountKey: async () => 'sk-test' },
    );
    const out = await memory.activate('u1', { service: 'openai', accountId: 'p1', model: 'text-embedding-3-small' });
    expect(out.ok).toBe(true);
    expect(auth).toBe('Bearer sk-test');
    expect(saved[0]).toMatchObject({ service: 'openai', vectorSize: '1536', openaiApiKey: 'sk-test' });
  });

  test('online without an account or address', async () => {
    const { memory } = build(router({}));
    expect(await memory.activate('u1', { service: 'openai', accountId: 'gone' })).toMatchObject({ ok: false, code: 'no_account' });
    expect(await memory.activate('u1', { service: 'openai' })).toMatchObject({ ok: false, code: 'invalid' });
  });

  test('an unreachable Qdrant is reported before the full test', async () => {
    const { memory, saved } = build(router(embeddings(768)));
    expect(await memory.activate('u1', { service: 'ollama' })).toMatchObject({ ok: false, code: 'qdrant' });
    expect(saved).toHaveLength(0);
  });

  test('a failing Qdrant test is not saved', async () => {
    const { memory, saved } = build(router({ ...embeddings(768), ...QDRANT }), {
      setup: {
        test: async () => ({ ok: false, message: 'Qdrant is not reachable at http://qdrant:6333.' }),
        save: async () => {},
        status: async () => ({}) as any,
      },
    });
    expect(await memory.activate('u1', { service: 'ollama' })).toMatchObject({ ok: false, code: 'qdrant' });
    expect(saved).toHaveLength(0);
  });
});

describe('state', () => {
  test('lists only usable OpenAI accounts', async () => {
    const mk = (over: object) => ({ providerId: 'x', userId: 'u', providerType: 'openai', displayName: 'OpenAI', status: 'active', hasSecrets: true, ...over });
    const { memory } = build(router({}), {
      accounts: async () => [mk({ providerId: 'a' }), mk({ providerId: 'b', providerType: 'anthropic' }), mk({ providerId: 'c', hasSecrets: false }), mk({ providerId: 'd', status: 'disabled' })],
    });
    const state = await memory.state('u');
    expect(state.accounts.map((a) => a.id)).toEqual(['a']);
    expect(state.configured).toBe(false);
    expect(state.ollama.state).toBe('missing');
  });
  test('configured ollama that does not answer is unreachable', async () => {
    const stored = { embeddingsService: 'ollama', embeddingsBaseUrl: 'http://localhost:11434/v1', embeddingsModel: 'nomic-embed-text', vectorSize: 768 };
    const { memory } = build(router({}), {}, stored);
    const state = await memory.state('u');
    expect(state.config?.service).toBe('ollama');
    expect(state.ollama.state).toBe('unreachable');
    expect(state.check?.ok).toBe(false);
  });
});
