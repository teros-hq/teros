import { afterEach, describe, expect, it } from 'bun:test'
import {
  classifyEmbeddingBatchError,
  generateEmbeddings,
  initializeOpenAI,
  setEmbeddingBatchReporter,
  type EmbeddingBatchFailure,
} from './embeddings'

const VECTOR = new Float32Array([0.5, 1])
const VECTOR_B64 = Buffer.from(VECTOR.buffer).toString('base64')

function embeddingResponse(init?: RequestInit): Response {
  const floats = JSON.parse(String(init?.body ?? '{}')).encoding_format === 'float'
  return new Response(
    JSON.stringify({
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: floats ? Array.from(VECTOR) : VECTOR_B64 }],
      model: 'text-embedding-3-small',
      usage: { prompt_tokens: 1, total_tokens: 1 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  )
}

function errorResponse(status: number, message: string, code: string): Response {
  return new Response(
    JSON.stringify({ error: { message, type: 'invalid_request_error', code } }),
    { status, headers: { 'content-type': 'application/json' } },
  )
}

describe('classifyEmbeddingBatchError', () => {
  it('[EMBED-AC-1] names per-text, auth, quota, rate limit, provider, and network', () => {
    expect(classifyEmbeddingBatchError({ status: 400, code: 'context_length_exceeded', message: 'maximum context length' })).toBe('per_text')
    expect(classifyEmbeddingBatchError({ status: 400, message: 'item 2 was rejected' })).toBe('per_text')
    expect(classifyEmbeddingBatchError({ status: 401, message: 'invalid api key' })).toBe('auth')
    expect(classifyEmbeddingBatchError({ status: 429, code: 'insufficient_quota', message: 'exceeded your current quota' })).toBe('quota')
    expect(classifyEmbeddingBatchError({ status: 429, code: 'rate_limit_exceeded', message: 'rate limit' })).toBe('rate_limit')
    expect(classifyEmbeddingBatchError({ status: 503, message: 'unavailable' })).toBe('provider_down')
    expect(classifyEmbeddingBatchError({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' })).toBe('network')
    expect(classifyEmbeddingBatchError({ status: 400, code: 'model_not_found', message: 'The model does not exist' })).toBe('unknown')
  })
})

describe('generateEmbeddings batch failure', () => {
  const notices: EmbeddingBatchFailure[] = []

  afterEach(() => {
    notices.length = 0
    setEmbeddingBatchReporter(null)
  })

  it('[EMBED-AC-2] retries one by one only after a per-text batch error', async () => {
    let calls = 0
    setEmbeddingBatchReporter((failure) => {
      notices.push(failure)
    })
    initializeOpenAI('test-key', {
      baseUrl: 'http://embeddings.test/v1',
      fetch: (async (_url: unknown, init?: RequestInit) => {
        calls += 1
        if (calls === 1) {
          return errorResponse(400, "This model's maximum context length is 8192 tokens", 'context_length_exceeded')
        }
        return embeddingResponse(init)
      }) as typeof fetch,
    })

    const vectors = await generateEmbeddings(['too long', 'ok'])
    expect(vectors).toHaveLength(2)
    expect(vectors[0][0]).toBeCloseTo(0.5)
    expect(vectors[1][1]).toBeCloseTo(1)
    expect(calls).toBe(3)
    expect(notices).toEqual([
      {
        provider: 'embeddings.test',
        model: 'text-embedding-3-small',
        batchSize: 2,
        errorClass: 'per_text',
      },
    ])
  })

  it('[EMBED-AC-2] auth, quota, rate limit, provider-down, network, and unknown fail once', async () => {
    const cases: Array<{ status?: number; code: string; message: string; errorClass: string; throwNetwork?: boolean }> = [
      { status: 401, code: 'invalid_api_key', message: 'Incorrect API key', errorClass: 'auth' },
      { status: 429, code: 'insufficient_quota', message: 'exceeded your current quota', errorClass: 'quota' },
      { status: 429, code: 'rate_limit_exceeded', message: 'Rate limit reached', errorClass: 'rate_limit' },
      { status: 503, code: 'server_error', message: 'Service unavailable', errorClass: 'provider_down' },
      { code: 'ECONNREFUSED', message: 'connect ECONNREFUSED', errorClass: 'network', throwNetwork: true },
      { status: 400, code: 'model_not_found', message: 'The model does not exist', errorClass: 'unknown' },
    ]

    for (const item of cases) {
      notices.length = 0
      let calls = 0
      setEmbeddingBatchReporter((failure) => {
        notices.push(failure)
      })
      initializeOpenAI('test-key', {
        baseUrl: 'http://embeddings.test/v1',
        fetch: (async () => {
          calls += 1
          if (item.throwNetwork) {
            throw Object.assign(new Error(item.message), { code: item.code })
          }
          return errorResponse(item.status ?? 500, item.message, item.code)
        }) as typeof fetch,
      })

      await expect(generateEmbeddings(['a', 'b'])).rejects.toThrow()
      expect(calls).toBe(1)
      expect(notices.map((notice) => notice.errorClass)).toEqual([item.errorClass])
      expect(notices[0]).toMatchObject({ provider: 'embeddings.test', model: 'text-embedding-3-small', batchSize: 2 })
    }
  })
})
