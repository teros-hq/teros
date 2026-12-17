import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { McaHttpServer } from '../../../mca-sdk/src/http-server'
import { McaHttpClient } from '../../src/services/mca-http-client'

const SECRET = 'd'.repeat(64)
const previousSecret = process.env.MCA_REQUEST_SIGNING_SECRET
const previousRequire = process.env.MCA_REQUIRE_SIGNATURE

let server: McaHttpServer
let baseUrl: string
let starts = 0
let finishes = 0
let firstMs = 0

beforeAll(async () => {
  process.env.MCA_REQUEST_SIGNING_SECRET = SECRET
  delete process.env.MCA_REQUIRE_SIGNATURE
  server = new McaHttpServer({ id: 'mca.test.retry', name: 'Retry', version: '1.0.0', port: 0, host: '127.0.0.1' })
  server.tool('work', {
    description: 'work',
    parameters: { type: 'object', properties: {} },
    handler: async (_args, ctx) => {
      starts++
      const ms = starts === 1 ? firstMs : 5
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms)
        ctx.signal?.addEventListener('abort', () => {
          clearTimeout(t)
          reject(new Error('aborted'))
        })
      })
      finishes++
      return 'worked'
    },
  })
  await server.start()
  baseUrl = `http://127.0.0.1:${(server as any).server.address().port}`
})

afterAll(async () => {
  await server.stop()
  if (previousSecret === undefined) delete process.env.MCA_REQUEST_SIGNING_SECRET
  else process.env.MCA_REQUEST_SIGNING_SECRET = previousSecret
  if (previousRequire !== undefined) process.env.MCA_REQUIRE_SIGNATURE = previousRequire
})

beforeEach(() => {
  starts = 0
  finishes = 0
})

const context = { userId: 'user_1', workspaceId: 'ws_1', appId: 'app_1', requestId: 'req_1' } as any

describe('McaHttpClient timeout retry against the real MCA HTTP server (MCASIG-REQ-4)', () => {
  it('[MCASIG-AC-8] a call that timed out and was cancelled is retried and runs, instead of being refused as already processed', async () => {
    firstMs = 2_000
    const client = new McaHttpClient({ baseUrl, signingSecret: SECRET, timeout: 150, maxRetries: 1 })

    const result = await client.callTool('work', {}, context)

    expect(result.success).toBe(true)
    expect(result.result).toBe('worked')
    expect(starts).toBe(2)
    expect(finishes).toBe(1)
  })

  it('[MCASIG-AC-8] every attempt is signed again, so a retry long after the first one is still inside the time window', async () => {
    firstMs = 5
    const bodies: any[] = []
    const realFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (url: any, init: any) => {
      bodies.push(JSON.parse(String(init.body)))
      calls++
      if (calls === 1) {
        await new Promise((r) => setTimeout(r, 20))
        throw new TypeError('fetch failed')
      }
      return realFetch(url, init)
    }) as typeof fetch
    try {
      const client = new McaHttpClient({ baseUrl, signingSecret: SECRET, timeout: 1_000, maxRetries: 1 })
      const result = await client.callTool('work', {}, context)
      expect(result.success).toBe(true)
    } finally {
      globalThis.fetch = realFetch
    }
    expect(bodies.length).toBe(2)
    expect(bodies[1].context.toolCallId).toBe(bodies[0].context.toolCallId)
    expect(bodies[1].context.signedAt).toBeGreaterThan(bodies[0].context.signedAt)
    expect(bodies[1].context.signature).not.toBe(bodies[0].context.signature)
  })
})
