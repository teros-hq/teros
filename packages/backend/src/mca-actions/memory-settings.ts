import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
} from '@teros/shared/memory/embeddings';
import type { SecretsManager } from '../secrets/secrets-manager';

export const MEMORY_MCA_ID = 'mca.teros.memory';

export const DEFAULT_QDRANT_URL = 'http://qdrant:6333';
export const DEFAULT_EMBEDDINGS_BASE_URL = 'https://api.openai.com/v1';

const DEFAULT_READINESS_TIMEOUT_MS = 3000;
const READINESS_PROBE_TEXT = 'teros memory readiness check';

export interface MemoryCredentials {
  qdrantUrl?: unknown;
  qdrantApiKey?: unknown;
  openaiApiKey?: unknown;
  embeddingsBaseUrl?: unknown;
  embeddingsModel?: unknown;
  vectorSize?: unknown;
}

export interface MemorySettings {
  qdrantUrl: string;
  qdrantApiKey?: string;
  openaiApiKey?: string;
  embeddingsBaseUrl?: string;
  embeddingsModel: string;
  vectorSize: number;
}

export type MemoryReadinessState =
  | 'ready'
  | 'not-configured'
  | 'qdrant-unreachable'
  | 'embeddings-unreachable'
  | 'embeddings-size-mismatch';

export interface MemoryReadiness {
  state: MemoryReadinessState;
  reason: string;
}

export interface MemoryReadinessDeps {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export type MemorySecretsSource = Pick<SecretsManager, 'mca'>;

function readText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function readVectorSize(value: unknown): number | undefined {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

export function readMemorySettings(secretsManager?: MemorySecretsSource): MemorySettings | null {
  const creds = secretsManager?.mca<MemoryCredentials>(MEMORY_MCA_ID);
  const embeddingsBaseUrl = readText(creds?.embeddingsBaseUrl);
  const openaiApiKey = readText(creds?.openaiApiKey);
  if (!embeddingsBaseUrl && !openaiApiKey) return null;
  return {
    qdrantUrl: readText(creds?.qdrantUrl) ?? DEFAULT_QDRANT_URL,
    qdrantApiKey: readText(creds?.qdrantApiKey),
    openaiApiKey,
    embeddingsBaseUrl,
    embeddingsModel: readText(creds?.embeddingsModel) ?? EMBEDDING_MODEL,
    vectorSize: readVectorSize(creds?.vectorSize) ?? EMBEDDING_DIMENSIONS,
  };
}

export function isMemoryConfigured(secretsManager?: MemorySecretsSource): boolean {
  return readMemorySettings(secretsManager) !== null;
}

export async function getMemoryReadiness(
  secretsManager?: MemorySecretsSource,
  deps: MemoryReadinessDeps = {},
): Promise<MemoryReadiness> {
  const settings = readMemorySettings(secretsManager);
  if (!settings) {
    return {
      state: 'not-configured',
      reason: 'Memory is not set up: no openaiApiKey or embeddingsBaseUrl is set.',
    };
  }

  const doFetch = deps.fetch ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;
  const qdrantUrl = stripTrailingSlashes(settings.qdrantUrl);
  const embeddingsBaseUrl = stripTrailingSlashes(
    settings.embeddingsBaseUrl ?? DEFAULT_EMBEDDINGS_BASE_URL,
  );

  let collectionsResponse: Response;
  try {
    collectionsResponse = await doFetch(`${qdrantUrl}/collections`, {
      method: 'GET',
      ...(settings.qdrantApiKey ? { headers: { 'api-key': settings.qdrantApiKey } } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return {
      state: 'qdrant-unreachable',
      reason: `Qdrant is not reachable at ${qdrantUrl}.`,
    };
  }
  if (!collectionsResponse.ok) {
    return {
      state: 'qdrant-unreachable',
      reason: `Qdrant at ${qdrantUrl} answered with HTTP ${collectionsResponse.status}.`,
    };
  }

  let embedding: number[];
  try {
    const embeddingsResponse = await doFetch(`${embeddingsBaseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(settings.openaiApiKey ? { authorization: `Bearer ${settings.openaiApiKey}` } : {}),
      },
      body: JSON.stringify({ model: settings.embeddingsModel, input: READINESS_PROBE_TEXT }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!embeddingsResponse.ok) {
      return {
        state: 'embeddings-unreachable',
        reason: `The embeddings endpoint at ${embeddingsBaseUrl} answered with HTTP ${embeddingsResponse.status} for model ${settings.embeddingsModel}.`,
      };
    }
    const body = (await embeddingsResponse.json()) as { data?: Array<{ embedding?: unknown }> };
    const first = body?.data?.[0]?.embedding;
    if (!Array.isArray(first)) {
      return {
        state: 'embeddings-unreachable',
        reason: `The embeddings endpoint at ${embeddingsBaseUrl} did not return a vector for model ${settings.embeddingsModel}.`,
      };
    }
    embedding = first as number[];
  } catch {
    return {
      state: 'embeddings-unreachable',
      reason: `The embeddings endpoint is not reachable at ${embeddingsBaseUrl} for model ${settings.embeddingsModel}.`,
    };
  }

  if (embedding.length !== settings.vectorSize) {
    return {
      state: 'embeddings-size-mismatch',
      reason: `The embeddings model ${settings.embeddingsModel} returns ${embedding.length}-dimension vectors but memory is configured for ${settings.vectorSize}. Set vectorSize to ${embedding.length} before the first memory is written, or pick a model that returns ${settings.vectorSize}.`,
    };
  }

  return {
    state: 'ready',
    reason: `Memory is ready: Qdrant at ${qdrantUrl}, embeddings from ${settings.embeddingsModel}.`,
  };
}
