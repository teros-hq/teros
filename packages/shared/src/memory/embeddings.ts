import OpenAI from 'openai';
import { isCloudEdition } from '../edition.js';
import { logger } from './logger.js';

let openaiClient: OpenAI | null = null;

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 1536;

interface OpenAICompatibleEmbeddingsOptions {
  baseUrl?: string;
  model?: string;
  dimensions?: number;
  fetch?: typeof fetch;
}

let embeddingModel = EMBEDDING_MODEL;
let embeddingDimensions = EMBEDDING_DIMENSIONS;
let embeddingProvider = 'openai';
let floatsRequested = false;

/** Why a batch embeddings call failed. Only `per_text` is retried one by one. */
export type EmbeddingBatchErrorClass =
  | 'per_text'
  | 'auth'
  | 'quota'
  | 'rate_limit'
  | 'provider_down'
  | 'network'
  | 'unknown';

export interface EmbeddingBatchFailure {
  provider: string;
  model: string;
  batchSize: number;
  errorClass: EmbeddingBatchErrorClass;
}

let embeddingBatchReporter: ((failure: EmbeddingBatchFailure) => void) | null = null;

/**
 * Receives each failed batch once. The backend points this at its error
 * reporter so a registered Sentry adapter hears it. This module still logs.
 *
 * @spec EMBED-REQ-2
 */
export function setEmbeddingBatchReporter(
  reporter: ((failure: EmbeddingBatchFailure) => void) | null,
): void {
  embeddingBatchReporter = reporter;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function validDimensions(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * Initialize the embeddings client. Any OpenAI-compatible `/embeddings`
 * endpoint is accepted through `baseUrl`; the API key is then optional.
 * Without options this is OpenAI `text-embedding-3-small` at 1536.
 */
export function initializeOpenAI(
  apiKey: string | undefined,
  options: OpenAICompatibleEmbeddingsOptions = {},
): void {
  const baseUrl = nonEmpty(options.baseUrl);
  const key = nonEmpty(apiKey) ?? (baseUrl ? 'not-needed' : undefined);
  if (!key) {
    throw new Error('An embeddings API key or base URL is required');
  }

  embeddingModel = nonEmpty(options.model) ?? EMBEDDING_MODEL;
  embeddingDimensions = validDimensions(options.dimensions) ?? EMBEDDING_DIMENSIONS;
  embeddingProvider = providerName(baseUrl);
  floatsRequested = baseUrl !== undefined;

  openaiClient = new OpenAI({
    apiKey: key,
    maxRetries: 0,
    ...(baseUrl ? { baseURL: baseUrl } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  logger.info(
    isCloudEdition()
      ? 'OpenAI client initialized for embeddings'
      : `Embeddings client initialized (model: ${embeddingModel}, dimensions: ${embeddingDimensions})`,
  );
}

/**
 * A configured endpoint is asked for floats: some ignore a base64 request and
 * answer floats, which the client would then decode as base64.
 *
 * @spec EMBED-REQ-3
 */
function encodingFormat(): { encoding_format?: 'float' } {
  return floatsRequested ? { encoding_format: 'float' } : {};
}

function getOpenAI(): OpenAI {
  if (!openaiClient) {
    throw new Error('Embeddings client not initialized. Call initializeOpenAI() first.');
  }
  return openaiClient;
}

export async function initEmbeddings() {
  return true;
}

export async function generateEmbedding(text: string): Promise<number[]> {
  if (typeof text !== 'string') {
    throw new Error(`generateEmbedding expects string, got ${typeof text}: ${JSON.stringify(text)}`);
  }

  if (!text || text.trim().length === 0) {
    throw new Error('generateEmbedding expects non-empty string');
  }

  const openai = getOpenAI();

  try {
    const response = await openai.embeddings.create({
      model: embeddingModel,
      input: text,
      dimensions: embeddingDimensions,
      ...encodingFormat(),
    });
    return response.data[0].embedding;
  } catch (error) {
    logger.error({ err: error, msg: 'Error generating embedding' });
    throw error;
  }
}

/**
 * Embed a batch. A per-text rejection (invalid input, too long, or one item
 * refused) is reported and then retried one text at a time. Auth, quota,
 * rate-limit, provider-down, and network failures are reported and rethrown
 * as they are. Anything else is the same: no catch-all retry.
 *
 * @spec EMBED-REQ-1
 */
export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  const openai = getOpenAI();

  try {
    const response = await openai.embeddings.create({
      model: embeddingModel,
      input: texts,
      dimensions: embeddingDimensions,
      ...encodingFormat(),
    });
    return response.data.map(item => item.embedding);
  } catch (error) {
    const errorClass = classifyEmbeddingBatchError(error);
    logger.error({ err: error, errorClass, msg: 'Error generating embeddings batch' });
    reportEmbeddingBatchFailure(texts.length, errorClass);
    if (errorClass === 'per_text') {
      return Promise.all(texts.map(text => generateEmbedding(text)));
    }
    throw error;
  }
}

function providerName(baseUrl: string | undefined): string {
  if (!baseUrl) return 'openai';
  try {
    return new URL(baseUrl).hostname || 'openai-compatible';
  } catch {
    return 'openai-compatible';
  }
}

function errorFields(error: unknown): { name: string; message: string; status?: number; code: string } {
  const record = error as {
    name?: string;
    message?: string;
    status?: number;
    code?: string | null;
    error?: { message?: string; code?: string | null };
    cause?: { code?: string; message?: string };
  };
  return {
    name: record?.name ?? '',
    message: `${record?.message ?? ''} ${record?.error?.message ?? ''} ${record?.cause?.message ?? ''}`,
    status: typeof record?.status === 'number' ? record.status : undefined,
    code: String(record?.code ?? record?.error?.code ?? record?.cause?.code ?? ''),
  };
}

/**
 * Explicit classes only. A 400 that does not name a bad input stays `unknown`
 * and is not retried.
 *
 * @spec EMBED-REQ-1
 */
export function classifyEmbeddingBatchError(error: unknown): EmbeddingBatchErrorClass {
  const { name, message, status, code } = errorFields(error);
  const blob = `${name} ${code} ${message}`;

  if (
    name === 'APIConnectionError' ||
    name === 'APIConnectionTimeoutError' ||
    /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code) ||
    code.startsWith('UND_ERR') ||
    /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed|network error|socket hang up/i.test(blob)
  ) {
    return 'network';
  }
  if (
    name === 'AuthenticationError' ||
    name === 'PermissionDeniedError' ||
    status === 401 ||
    status === 403 ||
    code === 'invalid_api_key' ||
    /invalid api key|incorrect api key|authentication/i.test(message)
  ) {
    return 'auth';
  }
  if (
    code === 'insufficient_quota' ||
    /insufficient_quota|exceeded your current quota|billing/i.test(message)
  ) {
    return 'quota';
  }
  if (
    name === 'RateLimitError' ||
    status === 429 ||
    code === 'rate_limit_exceeded' ||
    /rate limit/i.test(message)
  ) {
    return 'rate_limit';
  }
  if (name === 'InternalServerError' || (typeof status === 'number' && status >= 500)) {
    return 'provider_down';
  }
  if (
    status === 413 ||
    code === 'context_length_exceeded' ||
    code === 'string_above_max_length' ||
    /context[_ ]length|maximum context|too long|token limit|string_above_max_length|invalid input|empty input|must be a string|per-item|per item|\bitem \d+\b|input\[\d+\]/i.test(
      message,
    )
  ) {
    return 'per_text';
  }
  return 'unknown';
}

function reportEmbeddingBatchFailure(batchSize: number, errorClass: EmbeddingBatchErrorClass): void {
  const failure: EmbeddingBatchFailure = {
    provider: embeddingProvider,
    model: embeddingModel,
    batchSize,
    errorClass,
  };
  try {
    embeddingBatchReporter?.(failure);
  } catch {
    // The original error must still surface if the reporter fails.
  }
}
