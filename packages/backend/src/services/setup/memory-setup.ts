import type {
  MemoryAccount,
  MemoryActivateInput,
  MemoryActivateResult,
  MemoryCheck,
  MemoryConfig,
  MemoryDefaults,
  MemoryFailureCode,
  MemoryPullJob,
  MemoryState,
  OllamaProbe,
  SetupStatus,
} from '@teros/shared';
import { existsSync } from 'fs';
import { delimiter, join } from 'path';
import {
  DEFAULT_EMBEDDINGS_BASE_URL,
  DEFAULT_QDRANT_URL,
  getMemoryReadiness,
  MEMORY_MCA_ID,
  type MemoryCredentials,
  readMemorySettings,
} from '../../mca-actions/memory-settings';
import type { Fetch } from './forms';
import {
  OLLAMA_EMBEDDINGS_MODEL,
  OLLAMA_EMBEDDINGS_SIZE,
  OLLAMA_PULL_COMMAND,
  ollamaDefaultBaseUrl,
} from './memory-form';
import { SetupError } from './setup-service';

export const ONLINE_EMBEDDING_MODELS = [
  { id: 'text-embedding-3-small', vectorSize: 1536, recommended: true },
  { id: 'text-embedding-3-large', vectorSize: 3072, recommended: false },
];

const OLLAMA_PROBE_TIMEOUT_MS = 2500;
const EMBEDDINGS_TIMEOUT_MS = 20_000;
const QDRANT_TIMEOUT_MS = 4000;

export interface MemoryProviderAccount {
  providerId: string;
  userId: string;
  providerType: string;
  displayName: string;
  status: string;
  hasSecrets: boolean;
  config?: Record<string, any>;
}

export interface MemorySetupDeps {
  setup: {
    test(id: string, values: Record<string, string>, adminEmail?: string): Promise<{ ok: boolean; message: string; ms?: number; warning?: { code: string; params?: Record<string, string> } }>;
    save(id: string, values: Record<string, string>, userId: string): Promise<void>;
    status(userId: string, isAdmin: boolean): Promise<SetupStatus>;
  };
  secretsManager: { mca<T>(name: string): T | undefined };
  accounts(userId: string): Promise<MemoryProviderAccount[]>;
  accountKey(account: MemoryProviderAccount): Promise<string | null>;
  fetchImpl?: Fetch;
  inContainer?: () => boolean;
  hostHasOllama?: () => boolean;
}

export function ollamaRoot(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function hostHasOllama(
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): boolean {
  const fixed = ['/Applications/Ollama.app', '/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/usr/bin/ollama', '/usr/local/lib/ollama'];
  if (fixed.some((p) => exists(p))) return true;
  return (env.PATH ?? '').split(delimiter).some((dir) => dir && exists(join(dir, 'ollama')));
}

function modelMatches(installed: string, wanted: string): boolean {
  return installed === wanted || installed === `${wanted}:latest` || installed.startsWith(`${wanted}:`);
}

export async function probeOllama(
  baseUrl: string,
  model: string,
  fetchImpl: Fetch,
  opts: { binaryFound: boolean; expected: boolean },
): Promise<OllamaProbe> {
  try {
    const res = await fetchImpl(`${ollamaRoot(baseUrl)}/api/tags`, { signal: AbortSignal.timeout(OLLAMA_PROBE_TIMEOUT_MS) });
    if (res.ok) {
      const body = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
      const models = (body.models ?? []).map((m) => String(m.name ?? m.model ?? '')).filter(Boolean);
      return { state: 'ready', baseUrl, model, models, hasModel: models.some((m) => modelMatches(m, model)) };
    }
  } catch {}
  const state = opts.binaryFound || opts.expected ? 'unreachable' : 'missing';
  return { state, baseUrl, model, models: [], hasModel: false };
}

interface EmbeddingsProbe {
  ok: boolean;
  size?: number;
  status?: number;
  errorCode?: string;
  message?: string;
}

export async function probeEmbeddings(
  baseUrl: string,
  apiKey: string | undefined,
  model: string,
  fetchImpl: Fetch,
): Promise<EmbeddingsProbe> {
  try {
    const res = await fetchImpl(`${baseUrl.trim().replace(/\/+$/, '')}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      body: JSON.stringify({ model, input: 'teros memory check' }),
      signal: AbortSignal.timeout(EMBEDDINGS_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      const err = body?.error;
      return {
        ok: false,
        status: res.status,
        errorCode: typeof err === 'object' ? err?.code ?? err?.type : undefined,
        message: typeof err === 'string' ? err : err?.message,
      };
    }
    const vector = body?.data?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length === 0) return { ok: false, message: 'The service answered without a vector.' };
    return { ok: true, size: vector.length };
  } catch (err: any) {
    return { ok: false, message: String(err?.message ?? err) };
  }
}

function failureFor(probe: EmbeddingsProbe): { code: MemoryFailureCode; detail?: string } {
  const detail = probe.status ? [probe.status, probe.errorCode].filter(Boolean).join(' · ') : undefined;
  if (probe.status === 401 || probe.status === 403) return { code: 'rejected_key', detail };
  if (probe.status === 404) return { code: 'model_missing', detail };
  if (probe.status === undefined) return { code: 'unreachable', detail: probe.message };
  return { code: 'failed', detail };
}

function failureOfMessage(message: string): MemoryFailureCode {
  if (/qdrant/i.test(message)) return 'qdrant';
  if (/dimension|vector size/i.test(message)) return 'size';
  if (/HTTP 401|HTTP 403/.test(message)) return 'rejected_key';
  if (/HTTP 404/.test(message)) return 'model_missing';
  if (/not reachable|ECONN|fetch failed|timed out|aborted/i.test(message)) return 'unreachable';
  return 'failed';
}

class PullRunner {
  private job: (MemoryPullJob & { key: string }) | null = null;
  private controller: AbortController | null = null;

  constructor(private readonly fetchImpl: Fetch) {}

  current(): MemoryPullJob | null {
    if (!this.job) return null;
    const { key: _key, ...job } = this.job;
    return job;
  }

  start(baseUrl: string, model: string): MemoryPullJob {
    const key = `${ollamaRoot(baseUrl)}|${model}`;
    if (this.job?.state === 'running' && this.job.key === key) return this.current()!;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.job = { key, state: 'running', model, status: 'starting', completedBytes: 0, totalBytes: 0 };
    void this.run(this.job, baseUrl, model, controller);
    return this.current()!;
  }

  cancel(): MemoryPullJob | null {
    if (this.job?.state === 'running') {
      this.job.state = 'cancelled';
      this.controller?.abort();
    }
    return this.current();
  }

  private async run(job: MemoryPullJob, baseUrl: string, model: string, controller: AbortController): Promise<void> {
    const layers = new Map<string, { total: number; completed: number }>();
    try {
      const res = await this.fetchImpl(`${ollamaRoot(baseUrl)}/api/pull`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, stream: true }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`Ollama answered with HTTP ${res.status}.`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line) as { status?: string; digest?: string; total?: number; completed?: number; error?: string };
          if (event.error) throw new Error(event.error);
          if (event.status) job.status = event.status;
          if (event.digest && event.total) layers.set(event.digest, { total: event.total, completed: event.completed ?? 0 });
          job.totalBytes = [...layers.values()].reduce((n, l) => n + l.total, 0);
          job.completedBytes = [...layers.values()].reduce((n, l) => n + l.completed, 0);
        }
      }
      if (job.state === 'running') {
        job.state = 'done';
        job.status = 'success';
        job.completedBytes = job.totalBytes;
      }
    } catch (err: any) {
      if (job.state === 'cancelled') return;
      job.state = 'failed';
      job.error = String(err?.message ?? err);
    }
  }
}

function describeConfig(
  settings: ReturnType<typeof readMemorySettings>,
  stored: { embeddingsService?: unknown } | undefined,
): MemoryConfig | null {
  if (!settings) return null;
  const baseUrl = settings.embeddingsBaseUrl ?? DEFAULT_EMBEDDINGS_BASE_URL;
  const service =
    stored?.embeddingsService === 'ollama' || (stored?.embeddingsService !== 'openai' && /:11434(\/|$)/.test(baseUrl))
      ? 'ollama'
      : 'openai';
  return { service, baseUrl, model: settings.embeddingsModel, vectorSize: settings.vectorSize, qdrantUrl: settings.qdrantUrl };
}

export class MemorySetup {
  private readonly fetchImpl: Fetch;
  private readonly pulls: PullRunner;

  constructor(private readonly deps: MemorySetupDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.pulls = new PullRunner(this.fetchImpl);
  }

  defaults(): MemoryDefaults {
    const inContainer = this.deps.inContainer?.() ?? existsSync('/.dockerenv');
    return {
      ollamaBaseUrl: ollamaDefaultBaseUrl(inContainer),
      ollamaModel: OLLAMA_EMBEDDINGS_MODEL,
      ollamaVectorSize: Number(OLLAMA_EMBEDDINGS_SIZE),
      qdrantUrl: DEFAULT_QDRANT_URL,
      ollamaPullCommand: OLLAMA_PULL_COMMAND,
      onlineModels: ONLINE_EMBEDDING_MODELS,
    };
  }

  async accounts(userId: string): Promise<MemoryAccount[]> {
    const all = await this.deps.accounts(userId);
    return all
      .filter((a) => a.providerType === 'openai' && a.status !== 'disabled' && a.hasSecrets)
      .map((a) => ({ id: a.providerId, name: a.displayName, baseUrl: DEFAULT_EMBEDDINGS_BASE_URL }));
  }

  async state(userId: string, input: { ollamaUrl?: string } = {}): Promise<MemoryState> {
    const defaults = this.defaults();
    const settings = readMemorySettings(this.deps.secretsManager);
    const config = describeConfig(settings, this.deps.secretsManager.mca<{ embeddingsService?: unknown }>(MEMORY_MCA_ID));
    const ollamaUrl = input.ollamaUrl?.trim() || (config?.service === 'ollama' ? config.baseUrl : defaults.ollamaBaseUrl);
    const model = config?.service === 'ollama' ? config.model : defaults.ollamaModel;
    const [ollama, accounts, check] = await Promise.all([
      probeOllama(ollamaUrl, model, this.fetchImpl, {
        binaryFound: (this.deps.hostHasOllama ?? hostHasOllama)(),
        expected: config?.service === 'ollama' || ollamaUrl !== defaults.ollamaBaseUrl,
      }),
      this.accounts(userId),
      config ? this.check() : Promise.resolve(null),
    ]);
    return { configured: !!config, config, check, ollama, pull: this.pulls.current(), accounts, defaults };
  }

  private async check(): Promise<MemoryCheck> {
    const readiness = await getMemoryReadiness(this.deps.secretsManager, { fetch: this.fetchImpl, timeoutMs: 10_000 });
    if (readiness.state === 'ready') return { ok: true, message: readiness.reason };
    return { ok: false, message: readiness.reason, code: failureOfMessage(readiness.reason) };
  }

  pull(input: { ollamaUrl?: string; model?: string }): MemoryPullJob {
    const defaults = this.defaults();
    return this.pulls.start(input.ollamaUrl?.trim() || defaults.ollamaBaseUrl, input.model?.trim() || defaults.ollamaModel);
  }

  pullStatus(): MemoryPullJob | null {
    return this.pulls.current();
  }

  cancelPull(): MemoryPullJob | null {
    return this.pulls.cancel();
  }

  async activate(userId: string, input: MemoryActivateInput): Promise<MemoryActivateResult> {
    const defaults = this.defaults();
    const qdrantUrl = input.qdrantUrl?.trim() || defaults.qdrantUrl;
    const qdrantApiKey = input.qdrantApiKey?.trim() ?? '';
    let values: Record<string, string>;
    if (input.service === 'ollama') {
      const baseUrl = input.baseUrl?.trim() || defaults.ollamaBaseUrl;
      const model = input.model?.trim() || defaults.ollamaModel;
      const probe = await probeEmbeddings(baseUrl, undefined, model, this.fetchImpl);
      if (!probe.ok) return { ok: false, message: probe.message ?? '', ...failureFor(probe) };
      values = {
        service: 'ollama',
        embeddingsBaseUrl: baseUrl,
        embeddingsModel: model,
        vectorSize: String(probe.size),
        qdrantUrl,
        qdrantApiKey,
      };
    } else {
      const resolved = await this.onlineTarget(userId, input);
      if (!('baseUrl' in resolved)) return resolved;
      const probe = await probeEmbeddings(resolved.baseUrl, resolved.apiKey, resolved.model, this.fetchImpl);
      if (!probe.ok) return { ok: false, message: probe.message ?? '', ...failureFor(probe) };
      values = {
        service: 'openai',
        embeddingsBaseUrl: resolved.baseUrl,
        embeddingsModel: resolved.model,
        vectorSize: String(probe.size),
        openaiApiKey: resolved.apiKey ?? '',
        qdrantUrl,
        qdrantApiKey,
      };
    }
    const qdrant = await this.qdrantReachable(qdrantUrl, qdrantApiKey);
    if (qdrant) return { ok: false, code: 'qdrant', message: qdrant };
    const outcome = await this.deps.setup.test('memory', values);
    if (!outcome.ok) return { ok: false, code: failureOfMessage(outcome.message), message: outcome.message };
    try {
      await this.deps.setup.save('memory', values, userId);
    } catch (err) {
      if (err instanceof SetupError) return { ok: false, code: 'invalid', message: err.message };
      throw err;
    }
    return {
      ok: true,
      message: outcome.message,
      ...(outcome.ms !== undefined ? { ms: outcome.ms } : {}),
      ...(outcome.warning ? { warning: outcome.warning } : {}),
      status: await this.deps.setup.status(userId, true),
    };
  }

  private async qdrantReachable(url: string, apiKey: string): Promise<string | null> {
    const base = url.replace(/\/+$/, '');
    try {
      const res = await this.fetchImpl(`${base}/collections`, {
        ...(apiKey ? { headers: { 'api-key': apiKey } } : {}),
        signal: AbortSignal.timeout(QDRANT_TIMEOUT_MS),
      });
      return res.ok ? null : `Qdrant at ${base} answered with HTTP ${res.status}.`;
    } catch {
      return `Qdrant is not reachable at ${base}.`;
    }
  }

  private async onlineTarget(
    userId: string,
    input: MemoryActivateInput,
  ): Promise<{ baseUrl: string; apiKey?: string; model: string } | { ok: false; code: MemoryFailureCode; message: string }> {
    const model = input.model?.trim() ?? '';
    if (input.accountId) {
      const account = (await this.deps.accounts(userId)).find((a) => a.providerId === input.accountId);
      if (!account || account.providerType !== 'openai') {
        return { ok: false, code: 'no_account', message: 'That account is not connected any more.' };
      }
      const apiKey = await this.deps.accountKey(account);
      if (!apiKey) return { ok: false, code: 'no_key', message: 'That account has no key saved.' };
      return { baseUrl: DEFAULT_EMBEDDINGS_BASE_URL, apiKey, model: model || ONLINE_EMBEDDING_MODELS[0].id };
    }
    const baseUrl = input.baseUrl?.trim() ?? '';
    if (!baseUrl) return { ok: false, code: 'invalid', message: 'The service address is missing.' };
    if (!model) return { ok: false, code: 'invalid', message: 'The model name is missing.' };
    return { baseUrl, apiKey: input.apiKey?.trim() || undefined, model };
  }
}

export type { MemoryCredentials };
export { MEMORY_MCA_ID };
