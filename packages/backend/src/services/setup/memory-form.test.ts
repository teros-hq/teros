import { describe, expect, test } from 'bun:test';
import type { MemoryReadiness } from '../../mca-actions/memory-settings';
import { checkMemory, type FeatureCheckDeps } from './feature-checks';
import { fieldsFor } from './forms';
import { memoryChangeWarning, memoryForm, ollamaDefaultBaseUrl } from './memory-form';

function deps(creds: Record<string, unknown> | undefined, readiness: MemoryReadiness): FeatureCheckDeps {
  return {
    db: {} as any,
    secretsManager: {
      mca: () => creds,
      sourceOf: () => (creds ? 'product' : null),
    } as any,
    edition: 'self-hosted',
    userId: 'u1',
    probeRuntime: async () => ({ ok: true }),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    backgroundReady: async () => false,
    memoryReadiness: async () => readiness,
  };
}

const OLLAMA = {
  embeddingsService: 'ollama',
  embeddingsBaseUrl: 'http://host.docker.internal:11434/v1',
  embeddingsModel: 'nomic-embed-text',
  vectorSize: 768,
  qdrantUrl: 'http://qdrant:6333',
};

describe('memory row on getMemoryReadiness', () => {
  test('one reason per state', async () => {
    const cases: Array<[MemoryReadiness, string, string]> = [
      [{ state: 'not-configured', reason: '' }, 'missing', 'memory_not_set'],
      [{ state: 'qdrant-unreachable', reason: '' }, 'broken', 'memory_qdrant_unreachable'],
      [{ state: 'embeddings-unreachable', reason: '' }, 'broken', 'memory_embeddings_unreachable'],
      [
        { state: 'embeddings-size-mismatch', reason: 'The embeddings model nomic-embed-text returns 768-dimension vectors but memory is configured for 1536.' },
        'broken',
        'memory_size_mismatch',
      ],
    ];
    for (const [readiness, state, code] of cases) {
      const row = await checkMemory(deps(readiness.state === 'not-configured' ? undefined : OLLAMA, readiness));
      expect(row.state).toBe(state as any);
      expect(row.reason?.code).toBe(code);
    }
    const mismatch = await checkMemory(deps(OLLAMA, cases[3][0]));
    expect(mismatch.reason?.params).toMatchObject({ model: 'nomic-embed-text', size: '768', actual: '768' });
    const unreachable = await checkMemory(deps(OLLAMA, cases[2][0]));
    expect(unreachable.reason?.params).toMatchObject({ url: 'http://host.docker.internal:11434/v1', model: 'nomic-embed-text' });
  });

  test('ready names the model and size', async () => {
    const row = await checkMemory(deps(OLLAMA, { state: 'ready', reason: 'ok' }));
    expect(row).toMatchObject({ state: 'ready', detail: 'nomic-embed-text · 768' });
    expect(row.reason).toBeUndefined();
  });
});

describe('memory form: two ways', () => {
  test('Ollama first, prefilled for the platform, with the pull command; an OpenAI-compatible service second', () => {
    const fields = fieldsFor(memoryForm('http://host.docker.internal:11434/v1'), undefined);
    const service = fields.find((f) => f.key === 'service')!;
    expect(service.value).toBe('ollama');
    expect(service.options?.map((o) => o.value)).toEqual(['ollama', 'openai']);
    expect(service.options?.[0]).toMatchObject({
      command: 'ollama pull nomic-embed-text',
      preset: { embeddingsBaseUrl: 'http://host.docker.internal:11434/v1', embeddingsModel: 'nomic-embed-text', vectorSize: '768' },
    });
    expect(service.options?.[1].preset).toMatchObject({ embeddingsModel: 'text-embedding-3-small', vectorSize: '1536' });
    expect(fields.find((f) => f.key === 'embeddingsBaseUrl')?.value).toBe('http://host.docker.internal:11434/v1');
    expect(fields.find((f) => f.key === 'openaiApiKey')).toMatchObject({ required: false, showWhen: { key: 'service', values: ['openai'] } });
    expect(fields.find((f) => f.key === 'qdrantApiKey')?.required).toBe(false);
  });

  test('the Ollama address follows where the backend runs', () => {
    expect(ollamaDefaultBaseUrl(true)).toBe('http://host.docker.internal:11434/v1');
    expect(ollamaDefaultBaseUrl(false)).toBe('http://localhost:11434/v1');
  });
});

describe('saving over existing memories', () => {
  const scan = { collections: 2, points: 14, sizes: [1536] };

  test('a new vector size says the existing memories stop working', () => {
    expect(memoryChangeWarning(scan, { model: 'nomic-embed-text', size: 768 }, { model: 'text-embedding-3-small', size: 1536 })).toEqual({
      code: 'memory_size_changes',
      params: { existing: '1536', size: '768', points: '14' },
    });
  });

  test('a new model with the same size says old memories are not found reliably', () => {
    expect(memoryChangeWarning(scan, { model: 'other-1536', size: 1536 }, { model: 'text-embedding-3-small', size: 1536 })?.code).toBe(
      'memory_model_changes',
    );
  });

  test('no memories, or the same model and size: nothing to say', () => {
    expect(memoryChangeWarning({ collections: 0, points: 0, sizes: [] }, { model: 'x', size: 768 }, null)).toBeUndefined();
    expect(memoryChangeWarning(scan, { model: 'text-embedding-3-small', size: 1536 }, { model: 'text-embedding-3-small', size: 1536 })).toBeUndefined();
    expect(memoryChangeWarning(null, { model: 'x', size: 768 }, null)).toBeUndefined();
  });
});
