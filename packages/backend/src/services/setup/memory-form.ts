import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '@teros/shared/memory/embeddings';
import { existsSync } from 'fs';
import {
  DEFAULT_EMBEDDINGS_BASE_URL,
  DEFAULT_QDRANT_URL,
  getMemoryReadiness,
  MEMORY_MCA_ID,
  type MemoryCredentials,
  type MemoryReadiness,
  readMemorySettings,
} from '../../mca-actions/memory-settings';
import type { Fetch, SetupForm, TestOutcome, TestWarning } from './forms';

export const OLLAMA_EMBEDDINGS_MODEL = 'nomic-embed-text';
export const OLLAMA_EMBEDDINGS_SIZE = '768';
export const OPENAI_EMBEDDINGS_URL = DEFAULT_EMBEDDINGS_BASE_URL;
export const OPENAI_EMBEDDINGS_MODEL = EMBEDDING_MODEL;
export const OPENAI_EMBEDDINGS_SIZE = String(EMBEDDING_DIMENSIONS);
export const OLLAMA_PULL_COMMAND = `ollama pull ${OLLAMA_EMBEDDINGS_MODEL}`;

export function ollamaDefaultBaseUrl(inContainer: boolean = existsSync('/.dockerenv')): string {
  return inContainer ? 'http://host.docker.internal:11434/v1' : 'http://localhost:11434/v1';
}

type EmbeddingsService = 'ollama' | 'openai';

function trimmed(values: Record<string, string>, key: string): string {
  return (values[key] ?? '').trim();
}

function serviceOf(values: Record<string, string>): EmbeddingsService {
  return trimmed(values, 'service') === 'openai' ? 'openai' : 'ollama';
}

function storedService(stored: Record<string, any>): EmbeddingsService {
  if (stored.embeddingsService === 'openai' || stored.embeddingsService === 'ollama') return stored.embeddingsService;
  if (typeof stored.embeddingsBaseUrl === 'string' && /:11434(\/|$)/.test(stored.embeddingsBaseUrl)) return 'ollama';
  return 'openai';
}

export interface QdrantMemoryScan {
  collections: number;
  points: number;
  sizes: number[];
}

async function scanQdrant(
  qdrantUrl: string,
  qdrantApiKey: string | undefined,
  fetchImpl: Fetch,
): Promise<QdrantMemoryScan | null> {
  const base = qdrantUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = qdrantApiKey ? { 'api-key': qdrantApiKey } : {};
  try {
    const list = await fetchImpl(`${base}/collections`, { headers, signal: AbortSignal.timeout(3000) });
    if (!list.ok) return null;
    const body = (await list.json()) as { result?: { collections?: Array<{ name?: string }> } };
    const names = (body?.result?.collections ?? [])
      .map((c) => c?.name)
      .filter((n): n is string => typeof n === 'string' && n.startsWith('agent_'))
      .slice(0, 60);
    const scan: QdrantMemoryScan = { collections: 0, points: 0, sizes: [] };
    for (const name of names) {
      const res = await fetchImpl(`${base}/collections/${encodeURIComponent(name)}`, {
        headers,
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) continue;
      const info = (await res.json()) as {
        result?: { points_count?: number; config?: { params?: { vectors?: { size?: number } } } };
      };
      const points = info?.result?.points_count ?? 0;
      if (points <= 0) continue;
      scan.collections += 1;
      scan.points += points;
      const size = info?.result?.config?.params?.vectors?.size;
      if (typeof size === 'number' && !scan.sizes.includes(size)) scan.sizes.push(size);
    }
    return scan;
  } catch {
    return null;
  }
}

export function memoryChangeWarning(
  scan: QdrantMemoryScan | null,
  next: { model: string; size: number },
  previous: { model: string; size: number } | null,
): TestWarning | undefined {
  if (!scan || scan.points === 0) return undefined;
  const other = scan.sizes.find((s) => s !== next.size);
  if (other !== undefined) {
    return {
      code: 'memory_size_changes',
      params: { existing: String(other), size: String(next.size), points: String(scan.points) },
    };
  }
  if (previous && previous.model !== next.model) {
    return {
      code: 'memory_model_changes',
      params: { previous: previous.model, model: next.model, points: String(scan.points) },
    };
  }
  return undefined;
}

export function readinessOutcome(readiness: MemoryReadiness, model?: string, size?: number): TestOutcome {
  if (readiness.state === 'ready') return { ok: true, message: readiness.reason };
  const actual = readiness.state === 'embeddings-size-mismatch' ? /returns (\d+)-dimension/.exec(readiness.reason)?.[1] : undefined;
  if (actual && model && size) {
    return {
      ok: false,
      message: `The model ${model} returns ${actual}-dimension vectors, but the vector size says ${size}. Set the vector size to ${actual}.`,
    };
  }
  return { ok: false, message: readiness.reason };
}

export function memoryForm(ollamaBaseUrl: string = ollamaDefaultBaseUrl()): SetupForm {
  const ollamaPreset = {
    embeddingsBaseUrl: ollamaBaseUrl,
    embeddingsModel: OLLAMA_EMBEDDINGS_MODEL,
    vectorSize: OLLAMA_EMBEDDINGS_SIZE,
  };
  const openaiPreset = {
    embeddingsBaseUrl: OPENAI_EMBEDDINGS_URL,
    embeddingsModel: OPENAI_EMBEDDINGS_MODEL,
    vectorSize: OPENAI_EMBEDDINGS_SIZE,
  };
  const form: SetupForm = {
    id: 'memory',
    kind: 'mca',
    name: MEMORY_MCA_ID,
    testable: true,
    fields: [
      {
        key: 'service',
        label: 'Embeddings',
        secret: false,
        required: true,
        defaultValue: 'ollama',
        options: [
          { value: 'ollama', label: 'Ollama on this machine', preset: ollamaPreset, command: OLLAMA_PULL_COMMAND },
          { value: 'openai', label: 'An OpenAI-compatible service', preset: openaiPreset },
        ],
      },
      { key: 'embeddingsBaseUrl', label: 'Address', secret: false, required: true, defaultValue: ollamaPreset.embeddingsBaseUrl },
      { key: 'embeddingsModel', label: 'Model', secret: false, required: true, defaultValue: ollamaPreset.embeddingsModel },
      { key: 'vectorSize', label: 'Vector size', secret: false, required: true, defaultValue: ollamaPreset.vectorSize },
      {
        key: 'openaiApiKey',
        label: 'Key',
        secret: true,
        required: false,
        showWhen: { key: 'service', values: ['openai'] },
      },
      { key: 'qdrantUrl', label: 'Qdrant address', secret: false, required: true, defaultValue: DEFAULT_QDRANT_URL },
      { key: 'qdrantApiKey', label: 'Qdrant key', secret: true, required: false },
    ],
    toStored(values) {
      const service = serviceOf(values);
      const key = service === 'openai' ? trimmed(values, 'openaiApiKey') : '';
      const qdrantApiKey = trimmed(values, 'qdrantApiKey');
      return {
        embeddingsService: service,
        embeddingsBaseUrl: trimmed(values, 'embeddingsBaseUrl'),
        embeddingsModel: trimmed(values, 'embeddingsModel'),
        vectorSize: Number(trimmed(values, 'vectorSize')),
        qdrantUrl: trimmed(values, 'qdrantUrl') || DEFAULT_QDRANT_URL,
        ...(key ? { openaiApiKey: key } : {}),
        ...(qdrantApiKey ? { qdrantApiKey } : {}),
      };
    },
    fromStored(stored): Record<string, string> {
      if (!stored) return {};
      return {
        service: storedService(stored),
        embeddingsBaseUrl: String(stored.embeddingsBaseUrl ?? ''),
        embeddingsModel: String(stored.embeddingsModel ?? ''),
        vectorSize: stored.vectorSize ? String(stored.vectorSize) : '',
        openaiApiKey: String(stored.openaiApiKey ?? ''),
        qdrantUrl: String(stored.qdrantUrl ?? ''),
        qdrantApiKey: String(stored.qdrantApiKey ?? ''),
      };
    },
    async test(values, fetchImpl, context) {
      const size = Number(trimmed(values, 'vectorSize'));
      if (!Number.isInteger(size) || size <= 0) return { ok: false, message: 'Vector size must be a whole number above 0.' };
      const stored = form.toStored(values) as MemoryCredentials;
      const started = Date.now();
      const readiness = await getMemoryReadiness({ mca: <T>() => stored as T }, { fetch: fetchImpl, timeoutMs: 30_000 });
      const outcome = readinessOutcome(readiness, trimmed(values, 'embeddingsModel'), size);
      if (!outcome.ok) return outcome;
      const settings = readMemorySettings({ mca: <T>() => stored as T })!;
      const previous = context?.current ? readMemorySettings({ mca: <T>() => context.current as T }) : null;
      const scan = await scanQdrant(settings.qdrantUrl, settings.qdrantApiKey, fetchImpl);
      const warning = memoryChangeWarning(
        scan,
        { model: settings.embeddingsModel, size: settings.vectorSize },
        previous ? { model: previous.embeddingsModel, size: previous.vectorSize } : null,
      );
      return { ...outcome, ms: Date.now() - started, ...(warning ? { warning } : {}) };
    },
  };
  return form;
}
