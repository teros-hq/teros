import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { isCloudEdition, type WsHandlerContext } from '@teros/shared';
import { createAddProviderHandler } from '../../src/handlers/domains/provider/add';
import { ProviderService } from '../../src/services/provider-service';
import { InMemoryDb } from './_in-memory-db';
import { secrets } from '../../src/secrets/secrets-manager';

const REAL_MASTER_KEY = 'b'.repeat(64);
const secretsInternals = secrets as unknown as { loaded: boolean; systemSecrets: Map<string, unknown> };
let originalLoaded: boolean;
let originalEncryption: unknown;

beforeAll(() => {
  originalLoaded = secretsInternals.loaded;
  originalEncryption = secretsInternals.systemSecrets.get('encryption');
  secretsInternals.loaded = true;
  secretsInternals.systemSecrets.set('encryption', { masterKey: REAL_MASTER_KEY });
});

afterAll(() => {
  secretsInternals.loaded = originalLoaded;
  if (originalEncryption) secretsInternals.systemSecrets.set('encryption', originalEncryption);
  else secretsInternals.systemSecrets.delete('encryption');
});

const API_KEY = 'sk-custom-test-key-987';
const ctx = (userId: string): WsHandlerContext => ({ userId, sessionId: 's', connectionId: 'c' }) as any;

interface CapturedRequest {
  url: string;
  headers: Headers;
  body: any;
}

let requests: CapturedRequest[] = [];
const DEFAULT_MODELS = [{ id: 'kokoro' }, { id: 'glm5.3' }, { id: 'bge-m3' }];
let modelsPayload: unknown[] = DEFAULT_MODELS;
let chatResponder: (body: any) => Response | null = () => null;
let server: ReturnType<typeof Bun.serve>;
let BASE_URL = '';
const realFetch = globalThis.fetch;

function sseChunk(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function chatStream(model: string): Response {
  const body =
    sseChunk({
      id: 'c1',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null }],
    }) +
    sseChunk({
      id: 'c1',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    }) +
    'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      let body: any = text;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {}
      requests.push({ url: url.pathname, headers: req.headers, body });
      if (url.pathname.includes('/no-list/')) return new Response('not found', { status: 404 });
      if (url.pathname.endsWith('/models')) {
        return Response.json({ object: 'list', data: modelsPayload });
      }
      if (url.pathname.endsWith('/chat/completions')) return chatResponder(body) ?? chatStream(body?.model ?? 'unknown');
      return new Response('not found', { status: 404 });
    },
  });
  BASE_URL = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

beforeEach(() => {
  requests = [];
  modelsPayload = DEFAULT_MODELS;
  chatResponder = () => null;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const chatRequests = () => requests.filter((r) => r.url.endsWith('/chat/completions'));

async function addCustom(db: InMemoryDb, config: Record<string, any>, apiKey?: string) {
  const svc = new ProviderService(db as any);
  const handler = createAddProviderHandler(svc);
  const res: any = await handler(ctx('user_1'), {
    providerType: 'openai-compatible',
    displayName: 'Custom',
    config: { baseUrl: BASE_URL, ...config },
    ...(apiKey ? { auth: { apiKey } } : {}),
  });
  return { svc, res };
}

describe('provider.add — openai-compatible with an optional API key', () => {
  it.if(!isCloudEdition())('stores the API key encrypted and never returns it', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {}, API_KEY);

    const providerId = res.provider.providerId;
    const stored = await svc.getProviderSecrets('user_1', providerId);
    expect(stored?.apiKey).toBe(API_KEY);

    const record = await db.collection('user_providers').findOne({ providerId });
    expect(JSON.stringify(record)).not.toContain(API_KEY);
    expect(JSON.stringify(res)).not.toContain(API_KEY);
    expect(res.provider.test.ok).toBe(true);
  });

  it('adds a provider without a key and stores no secrets', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});

    expect(res.provider.providerType).toBe('openai-compatible');
    expect(res.provider.test.ok).toBe(true);
    expect(await svc.getProviderSecrets('user_1', res.provider.providerId)).toBeNull();
    const record = await db.collection('user_providers').findOne({ providerId: res.provider.providerId });
    expect(record?.encryptedData).toBeUndefined();
  });
});

describe('ProviderService.testProvider — openai-compatible probe model', () => {
  it.if(!isCloudEdition())('probes the pinned config.model even when /v1/models lists other models first', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { model: 'deepseek-v4-flash' });
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    const chats = chatRequests();
    expect(chats.length).toBe(1);
    expect(chats[0].body.model).toBe('deepseek-v4-flash');
  });

  it('probes the first listed model when no model is pinned', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    const chats = chatRequests();
    expect(chats.length).toBe(1);
    expect(chats[0].body.model).toBe('kokoro');
  });

  it.if(!isCloudEdition())('sends the stored key as a Bearer token on the probe', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { model: 'deepseek-v4-flash' }, API_KEY);
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    const chats = chatRequests();
    expect(chats.length).toBe(1);
    expect(chats[0].headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
  });

  it.if(!isCloudEdition())('returns a failed result instead of throwing when /v1/models is unreachable and nothing is pinned', async () => {
    const db = new InMemoryDb();
    const svc = new ProviderService(db as any);
    const provider = await svc.addProvider('user_1', {
      providerType: 'openai-compatible',
      displayName: 'Custom',
      config: { baseUrl: BASE_URL },
    });
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed: connect ECONNREFUSED');
    }) as any;

    const result = await svc.testProvider(provider.providerId);

    expect(result.ok).toBe(false);
    expect(result.error).toContain('could not discover models');
  });
});

describe.if(!isCloudEdition())('openai-compatible — the pinned config.model is the only model', () => {
  const storedModelStrings = async (db: InMemoryDb, providerId: string) => {
    const record: any = await db.collection('user_providers').findOne({ providerId });
    return (record?.models ?? []).map((m: any) => m.modelString);
  };

  it('stores exactly the pinned model at add while /v1/models lists three other models', async () => {
    const db = new InMemoryDb();
    const { res } = await addCustom(db, { model: 'deepseek-v4-flash' });

    expect(res.provider.test.ok).toBe(true);
    expect(await storedModelStrings(db, res.provider.providerId)).toEqual(['deepseek-v4-flash']);
  });

  it('keeps exactly the pinned model after a later re-discovery', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { model: 'deepseek-v4-flash' });

    const again = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(again.ok).toBe(true);
    expect(again.models?.map((m) => m.modelString)).toEqual(['deepseek-v4-flash']);
    expect(await storedModelStrings(db, res.provider.providerId)).toEqual(['deepseek-v4-flash']);
    expect(chatRequests().every((r) => r.body.model === 'deepseek-v4-flash')).toBe(true);
  });

  it('stores all three discovered models when nothing is pinned', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    await svc.testProvider(res.provider.providerId);

    expect(await storedModelStrings(db, res.provider.providerId)).toEqual(['kokoro', 'glm5.3', 'bge-m3']);
  });
});

const invalidRequest = (message = 'Invalid request. Check your request parameters.') =>
  Response.json({ error: { message, type: 'invalid_request_error', param: null, code: '400' } }, { status: 400 });

describe.if(!isCloudEdition())('openai-compatible — a discovered model gets only what was configured', () => {
  it('the probe of an unknown model carries no temperature, top_p or reasoning effort', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    const body = chatRequests()[0].body;
    expect('temperature' in body).toBe(false);
    expect('top_p' in body).toBe(false);
    expect('reasoning_effort' in body).toBe(false);
    expect(body.max_tokens).toBe(200);
    expect(body.tools.length).toBe(1);
  });

  it('a configured temperature the endpoint rejects is retried without it, and the omission is remembered', async () => {
    const { LLMClientFactory } = await import('@teros/core');
    chatResponder = (body) => ('temperature' in body ? invalidRequest() : null);
    const config = { baseUrl: `${BASE_URL}/remember-${Date.now()}`, model: 'kimi-like', temperature: 0.7 };
    const message = [
      {
        info: { id: 'm', sessionID: 's', role: 'user', time: { created: 0 } },
        parts: [{ type: 'text', id: 'p', sessionID: 's', messageID: 'm', text: 'hi' }],
      },
    ] as any;

    const first = await LLMClientFactory.create({ provider: 'openai-compatible', 'openai-compatible': config });
    let reply = '';
    await first.streamMessage({ messages: message, maxTokens: 50, callbacks: { onText: (t) => void (reply += t) } });
    expect(reply).toBe('OK');
    expect(chatRequests().length).toBe(2);
    expect(chatRequests()[0].body.temperature).toBe(0.7);
    expect('temperature' in chatRequests()[1].body).toBe(false);
    expect(chatRequests()[1].body.max_tokens).toBe(50);

    requests = [];
    const second = await LLMClientFactory.create({ provider: 'openai-compatible', 'openai-compatible': config });
    await second.streamMessage({ messages: message, maxTokens: 50 });
    expect(chatRequests().length).toBe(1);
    expect('temperature' in chatRequests()[0].body).toBe(false);
  });

  it('a 400 on the bare request fails the probe with the endpoint message and names the model', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { model: 'not-a-chat-model' });
    chatResponder = () => invalidRequest('This model only does embeddings');

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('This model only does embeddings');
    expect(result.errorCode).toBe('model_rejected');
    expect(result.testedModel).toBe('not-a-chat-model');
  });
});

describe.if(!isCloudEdition())('openai-compatible — discovery reads what the endpoint says about each model', () => {
  const NAN_LIKE = [
    { id: 'kokoro', mode: 'audio_speech', object: 'model' },
    { id: 'whisper', mode: 'audio_transcription', object: 'model' },
    { id: 'qwen3-embedding', mode: 'embedding', object: 'model' },
    { id: 'rerank', mode: 'rerank', object: 'model' },
    { id: 'gemma4', object: 'model' },
    { id: 'glm5.3', mode: 'chat', max_input_tokens: 1048576, object: 'model' },
    { id: 'hy4-flash', mode: 'chat', max_input_tokens: 1000000, max_output_tokens: 16000, object: 'model' },
  ];

  it('skips non-chat models: the first declared chat model is probed and becomes the default', async () => {
    modelsPayload = NAN_LIKE;
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    expect(chatRequests().map((r) => r.body.model)).toEqual(['glm5.3']);
    expect(result.models?.map((m) => m.modelString)).toEqual(['glm5.3', 'hy4-flash', 'gemma4']);
    expect(result.otherModels?.map((m) => [m.modelString, m.kind])).toEqual([
      ['kokoro', 'speech'],
      ['whisper', 'transcription'],
      ['qwen3-embedding', 'embedding'],
      ['rerank', 'rerank'],
    ]);
    const record: any = await db.collection('user_providers').findOne({ providerId: res.provider.providerId });
    expect(record.defaultModelId).toBe('openai-compatible-glm5-3');
    expect(record.otherModels.length).toBe(4);
  });

  it('takes the context window and output limit from the endpoint when it gives them', async () => {
    modelsPayload = NAN_LIKE;
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    const result = await svc.testProvider(res.provider.providerId);
    const byName = Object.fromEntries((result.models ?? []).map((m) => [m.modelString, m]));
    expect(byName['glm5.3'].context).toEqual({ maxTokens: 1048576, maxOutputTokens: 32768 });
    expect(byName['hy4-flash'].context).toEqual({ maxTokens: 1000000, maxOutputTokens: 16000 });
    expect(byName['gemma4'].context).toEqual({ maxTokens: 128000, maxOutputTokens: 32768 });
    expect(byName['glm5.3'].detected?.context).toBe(true);
    expect(byName['gemma4'].detected).toBeUndefined();
  });

  it('reads OpenRouter-style tools, vision and context fields', async () => {
    modelsPayload = [
      {
        id: 'vendor/text-only',
        context_length: 65536,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
        supported_parameters: ['max_tokens', 'temperature'],
        top_provider: { max_completion_tokens: 8192 },
      },
      {
        id: 'vendor/sees',
        context_length: 200000,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
        supported_parameters: ['tools', 'tool_choice'],
      },
      { id: 'vendor/draws', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
    ];
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    const result = await svc.testProvider(res.provider.providerId);
    const byName = Object.fromEntries((result.models ?? []).map((m) => [m.modelString, m]));
    expect(byName['vendor/text-only'].capabilities.tools).toBe(false);
    expect(byName['vendor/text-only'].capabilities.vision).toBe(false);
    expect(byName['vendor/text-only'].context).toEqual({ maxTokens: 65536, maxOutputTokens: 8192 });
    expect(byName['vendor/sees'].capabilities.tools).toBe(true);
    expect(byName['vendor/sees'].capabilities.vision).toBe(true);
    expect(result.otherModels?.map((m) => [m.modelString, m.kind])).toEqual([['vendor/draws', 'image']]);
  });

  it('with nothing declared, tries the next model when the endpoint rejects one, up to a small cap', async () => {
    modelsPayload = [{ id: 'tts-thing' }, { id: 'embed-thing' }, { id: 'real-chat' }, { id: 'never-tried' }];
    chatResponder = (body) =>
      body.model === 'real-chat' ? null : Response.json({ error: { message: 'Not Found' } }, { status: 404 });
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    expect(chatRequests().map((r) => r.body.model)).toEqual(['tts-thing', 'embed-thing', 'real-chat']);
    expect(result.testedModel).toBe('real-chat');
    const record: any = await db.collection('user_providers').findOne({ providerId: res.provider.providerId });
    expect(record.defaultModelId).toBe('openai-compatible-real-chat');
    expect(record.models.find((m: any) => m.modelString === 'real-chat').kind).toBe('chat');
    expect(record.models.find((m: any) => m.modelString === 'real-chat').kindSource).toBe('probe');
  });

  it('stops after the cap and names every model it tried', async () => {
    modelsPayload = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    chatResponder = () => Response.json({ error: { message: 'Not Found' } }, { status: 404 });
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(false);
    expect(chatRequests().length).toBe(3);
    expect(result.errorCode).toBe('model_rejected');
    expect(result.testedModel).toBe('a, b, c');
  });

  it('a model picked from the list is the one probed; the whole list is kept', async () => {
    modelsPayload = NAN_LIKE;
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { preferredModel: 'hy4-flash' });
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    expect(chatRequests().map((r) => r.body.model)).toEqual(['hy4-flash']);
    expect(result.models?.length).toBe(3);
    expect(result.defaultModelId).toBe('openai-compatible-hy4-flash');
  });

  it('a default model that disappears from the endpoint is kept as gone, not replaced', async () => {
    modelsPayload = NAN_LIKE;
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { preferredModel: 'hy4-flash' });
    await svc.testProvider(res.provider.providerId, { probe: true });

    modelsPayload = NAN_LIKE.filter((m) => m.id !== 'hy4-flash');
    requests = [];
    const refreshed = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(refreshed.ok).toBe(false);
    expect(refreshed.error).toContain('hy4-flash');
    expect(chatRequests().length).toBe(0);
    const record: any = await db.collection('user_providers').findOne({ providerId: res.provider.providerId });
    expect(record.defaultModelId).toBe('openai-compatible-hy4-flash');
    expect(record.models.find((m: any) => m.modelString === 'hy4-flash').gone).toBe(true);
  });
});

describe.if(!isCloudEdition())('provider.discover — the models of an endpoint before it is added', () => {
  it('lists chat models and the other kinds separately, with the key sent as Bearer', async () => {
    const { createDiscoverModelsHandler } = await import('../../src/handlers/domains/provider/discover');
    modelsPayload = [
      { id: 'kokoro', mode: 'audio_speech' },
      { id: 'glm5.3', mode: 'chat' },
    ];
    const handler = createDiscoverModelsHandler(new ProviderService(new InMemoryDb() as any));
    const res: any = await handler(ctx('user_1'), { providerType: 'openai-compatible', baseUrl: BASE_URL, apiKey: API_KEY });

    expect(res.ok).toBe(true);
    expect(res.models.map((m: any) => m.modelString)).toEqual(['glm5.3']);
    expect(res.otherModels.map((m: any) => m.kind)).toEqual(['speech']);
    expect(requests[0].headers.get('authorization')).toBe(`Bearer ${API_KEY}`);
  });

  it('answers ok:false with the reason when the endpoint has no model list', async () => {
    const { createDiscoverModelsHandler } = await import('../../src/handlers/domains/provider/discover');
    const handler = createDiscoverModelsHandler(new ProviderService(new InMemoryDb() as any));
    const res: any = await handler(ctx('user_1'), { providerType: 'openai-compatible', baseUrl: `${BASE_URL}/no-list` });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('could not discover models');
  });
});

describe.if(!isCloudEdition())('openai-compatible — settings a person sets for one model', () => {
  it('stores a temperature, context window and output limit per model, and clears them with null', async () => {
    const { createUpdateProviderHandler } = await import('../../src/handlers/domains/provider/update');
    const { modelSettingFor, applyModelSetting } = await import('../../src/services/provider-service');
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    const update = createUpdateProviderHandler(db as any, svc);
    const providerId = res.provider.providerId;

    await update(ctx('user_1'), {
      providerId,
      modelSetting: { model: 'glm5.3', temperature: 0.4, contextWindow: 65536, maxOutputTokens: 4096 },
    });
    let record: any = await db.collection('user_providers').findOne({ providerId });
    expect(record.config.baseUrl).toBe(BASE_URL);
    expect(modelSettingFor(record.config, 'glm5.3')).toEqual({
      model: 'glm5.3',
      temperature: 0.4,
      contextWindow: 65536,
      maxOutputTokens: 4096,
    });
    const glm = record.models.find((m: any) => m.modelString === 'glm5.3');
    expect(applyModelSetting(glm, modelSettingFor(record.config, 'glm5.3')).context).toEqual({
      maxTokens: 65536,
      maxOutputTokens: 4096,
    });

    await update(ctx('user_1'), { providerId, modelSetting: { model: 'glm5.3', temperature: null, contextWindow: null, maxOutputTokens: null } });
    record = await db.collection('user_providers').findOne({ providerId });
    expect(modelSettingFor(record.config, 'glm5.3')).toBeUndefined();
  });

  it('rejects a temperature out of range', async () => {
    const { createUpdateProviderHandler } = await import('../../src/handlers/domains/provider/update');
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    const update = createUpdateProviderHandler(db as any, svc);
    await expect(
      update(ctx('user_1'), { providerId: res.provider.providerId, modelSetting: { model: 'glm5.3', temperature: 7 } }),
    ).rejects.toThrow('temperature');
  });
});

describe.if(isCloudEdition())('cloud: a customer adding or testing an OpenAI-compatible endpoint gets what origin/dev gave', () => {
  const stored = async (db: InMemoryDb, providerId: string) => (await db.collection('user_providers').findOne({ providerId })) as any;

  it('a pinned model keeps the whole /v1/models list stored, and the probe answers on the first listed model, as origin/dev', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, { model: 'deepseek-v4-flash' });
    requests = [];

    const result = await svc.testProvider(res.provider.providerId, { probe: true });

    expect(result.ok).toBe(true);
    const record = await stored(db, res.provider.providerId);
    expect(record.models.map((m: any) => m.modelString)).toEqual(['kokoro', 'glm5.3', 'bge-m3']);
    expect(record.otherModels).toBeUndefined();
    expect(chatRequests().map((r) => r.body.model)).toEqual(['kokoro']);
  });

  it('an API key given with the endpoint is not stored and the add tests without it, as origin/dev', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {}, API_KEY);

    expect(res.provider.test.ok).toBe(true);
    expect(await svc.getProviderSecrets('user_1', res.provider.providerId)).toBeNull();
    expect((await stored(db, res.provider.providerId)).encryptedData).toBeUndefined();
    expect(requests.every((r) => r.headers.get('authorization') === null)).toBe(true);
  });

  it('provider.update ignores per-model settings and nothing reads them, as origin/dev', async () => {
    const { createUpdateProviderHandler } = await import('../../src/handlers/domains/provider/update');
    const { modelSettingFor } = await import('../../src/services/provider-service');
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    const update = createUpdateProviderHandler(db as any, svc);
    const providerId = res.provider.providerId;

    await update(ctx('user_1'), { providerId, modelSetting: { model: 'glm5.3', temperature: 7 } });

    const record = await stored(db, providerId);
    expect(record.config.modelSettings).toBeUndefined();
    expect(modelSettingFor({ modelSettings: [{ model: 'glm5.3', temperature: 0.4 }] }, 'glm5.3')).toBeUndefined();
  });

  it('falls back to the pinned model when the endpoint lists nothing', async () => {
    const db = new InMemoryDb();
    modelsPayload = [];
    const { svc, res } = await addCustom(db, { model: 'deepseek-v4-flash' });

    const result = await svc.testProvider(res.provider.providerId);

    expect(result.ok).toBe(true);
    expect((await stored(db, res.provider.providerId)).models.map((m: any) => m.modelString)).toEqual(['deepseek-v4-flash']);
  });

  it('every listed model is stored with the defaults origin/dev used, whatever the endpoint declares', async () => {
    const db = new InMemoryDb();
    modelsPayload = [
      { id: 'embed-1', type: 'embedding' },
      { id: 'chat-1', context_length: 8000, supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'] } },
    ];
    const { svc, res } = await addCustom(db, {});

    await svc.testProvider(res.provider.providerId, { probe: true });

    const record = await stored(db, res.provider.providerId);
    expect(record.models.map((m: any) => m.modelString)).toEqual(['embed-1', 'chat-1']);
    for (const m of record.models) {
      expect(m.capabilities).toEqual({ streaming: true, tools: true, vision: false, thinking: false, reasoningLevel: 1 });
      expect(m.context).toEqual({ maxTokens: 128000, maxOutputTokens: 32768 });
      expect(m.kind).toBeUndefined();
    }
  });

  it('a probe never changes the default model', async () => {
    const db = new InMemoryDb();
    const { svc, res } = await addCustom(db, {});
    const before = (await stored(db, res.provider.providerId)).defaultModelId;
    chatResponder = (body) => (body?.model === 'kokoro' ? invalidRequest() : null);

    await svc.testProvider(res.provider.providerId, { probe: true });

    expect((await stored(db, res.provider.providerId)).defaultModelId).toBe(before);
    expect(chatRequests().map((r) => r.body.model)).toEqual(['kokoro']);
  });
});
