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

  openaiClient = new OpenAI({
    apiKey: key,
    ...(baseUrl ? { baseURL: baseUrl } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  logger.info(
    isCloudEdition()
      ? 'OpenAI client initialized for embeddings'
      : `Embeddings client initialized (model: ${embeddingModel}, dimensions: ${embeddingDimensions})`,
  );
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
    });
    return response.data[0].embedding;
  } catch (error) {
    logger.error({ err: error, msg: 'Error generating embedding' });
    throw error;
  }
}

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
    });
    return response.data.map(item => item.embedding);
  } catch (error) {
    logger.error({ err: error, msg: 'Error generating embeddings batch' });
    return Promise.all(texts.map(text => generateEmbedding(text)));
  }
}
