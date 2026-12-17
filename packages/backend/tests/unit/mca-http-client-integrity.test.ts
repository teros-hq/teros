/**
 * McaHttpClient — what the backend signs (MCASIG, TPV-02).
 *
 * A real Node HTTP server captures the request bodies the client sends and
 * checks them with the shared verifier, exactly as the MCA HTTP server does.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { createServer, type Server } from 'node:http'
import { hashToolArguments, verifyRequest } from '@teros/shared'
import { McaHttpClient } from '../../src/services/mca-http-client'

const SECRET = 'c'.repeat(64)

let server: Server
let port: number
const bodies: any[] = []
let nativeFetch: typeof fetch

function verifies(body: any): boolean {
  const ctx = body.context
  return verifyRequest(
    {
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
      appId: ctx.appId,
      toolCallId: ctx.toolCallId,
      tool: body.tool,
      argsHash: hashToolArguments(body.arguments),
      signedAt: ctx.signedAt,
    },
    ctx.signature,
    SECRET,
  )
}

beforeAll(async () => {
  nativeFetch = (typeof Bun !== 'undefined' && (Bun as any).fetch) || fetch
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      bodies.push(JSON.parse(raw))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id: 'r', type: 'tool_result', timestamp: '', version: '1.0', success: true, result: 'ok' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  port = typeof address === 'object' && address ? address.port : 0
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  globalThis.fetch = nativeFetch
  bodies.length = 0
})

function client(): McaHttpClient {
  return new McaHttpClient({ baseUrl: `http://127.0.0.1:${port}`, signingSecret: SECRET, maxRetries: 0 })
}

const context = (userId: string) => ({
  userId,
  workspaceId: 'ws_1',
  appId: 'app_1',
  // Same per-millisecond requestId the tool executor builds (`req-${Date.now()}`).
  requestId: 'req-1765000000000',
})

describe('McaHttpClient — MCASIG signing', () => {
  it('[MCASIG-AC-5] a signed call carries tool, arguments hash and signedAt that the MCA verifier accepts', async () => {
    const args = { path: '/workspace/a.txt', options: { z: 1, a: undefined } }
    const before = Date.now()
    await client().callTool('read-file', args, context('user_1'))
    const body = bodies[0]
    expect(body.context.signedAt).toBeGreaterThanOrEqual(before)
    expect(body.context.signedAt).toBeLessThanOrEqual(Date.now())
    expect(verifies(body)).toBe(true)
  })

  it('[MCASIG-AC-5] toolCallIds are fresh per call, even with the same requestId in the same millisecond', async () => {
    const c = client()
    await Promise.all([
      c.callTool('read-file', { p: 1 }, context('user_a')),
      c.callTool('read-file', { p: 2 }, context('user_b')),
      c.callTool('read-file', { p: 3 }, context('user_a')),
    ])
    const ids = bodies.map((b) => b.context.toolCallId)
    expect(new Set(ids).size).toBe(3)
    expect(ids).not.toContain('req-1765000000000')
    expect(bodies.every(verifies)).toBe(true)
  })

  it('[MCASIG-AC-1] the signature the client produced does not cover another tool', async () => {
    await client().callTool('read-file', { path: 'a' }, context('user_1'))
    expect(verifies({ ...bodies[0], tool: 'delete-file' })).toBe(false)
  })

  it('[MCASIG-AC-2] the signature the client produced does not cover other arguments', async () => {
    await client().callTool('read-file', { path: 'a' }, context('user_1'))
    expect(verifies({ ...bodies[0], arguments: { path: 'b' } })).toBe(false)
  })
})
