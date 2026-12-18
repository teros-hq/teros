/**
 * MCA SDK — the request signing secret and the callback token are separate
 * (MCAKEY, TPV-03).
 *
 * The HTTP server verifies tool calls with MCA_REQUEST_SIGNING_SECRET only;
 * the backend client authorizes callbacks with MCA_CALLBACK_TOKEN only.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { hashToolArguments, signRequest } from '@teros/shared';
import { McaBackendClient } from '../src/backend-client';
import { McaHttpServer } from '../src/http-server';

const SIGNING_SECRET = 'd'.repeat(64);
const CALLBACK_TOKEN = 'e'.repeat(64);
const saved = {
  signing: process.env.MCA_REQUEST_SIGNING_SECRET,
  callback: process.env.MCA_CALLBACK_TOKEN,
  require: process.env.MCA_REQUIRE_SIGNATURE,
};

let server: McaHttpServer;
let baseUrl: string;
let runs = 0;
let seq = 0;

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  delete process.env.MCA_REQUIRE_SIGNATURE;
  server = new McaHttpServer({ id: 'mca.test.secrets', name: 'Secrets', version: '1.0.0', port: 0, host: '127.0.0.1' });
  server.tool('echo', {
    description: 'echo',
    parameters: { type: 'object', properties: {} },
    handler: async () => {
      runs++;
      return 'ok';
    },
  });
  await server.start();
  baseUrl = `http://127.0.0.1:${(server as any).server.address().port}`;
});

afterAll(async () => {
  await server.stop();
  restore('MCA_REQUEST_SIGNING_SECRET', saved.signing);
  restore('MCA_CALLBACK_TOKEN', saved.callback);
  restore('MCA_REQUIRE_SIGNATURE', saved.require);
});

afterEach(() => {
  runs = 0;
  process.env.MCA_REQUEST_SIGNING_SECRET = SIGNING_SECRET;
  process.env.MCA_CALLBACK_TOKEN = CALLBACK_TOKEN;
});

async function callSignedWith(secret: string): Promise<{ status: number; body: any }> {
  const context = { userId: 'user_1', workspaceId: 'ws_1', appId: 'app_1', toolCallId: `tc_${++seq}`, signedAt: Date.now() };
  const signature = signRequest({ ...context, tool: 'echo', argsHash: hashToolArguments({}) }, secret);
  const res = await fetch(`${baseUrl}/tools/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: `req_${seq}`, type: 'tool_call', timestamp: '', version: '1.0', tool: 'echo', arguments: {}, context: { ...context, signature } }),
  });
  return { status: res.status, body: await res.json() };
}

describe('McaHttpServer — MCAKEY signing secret', () => {
  it('[MCAKEY-AC-3] a call signed with MCA_REQUEST_SIGNING_SECRET runs', async () => {
    process.env.MCA_REQUEST_SIGNING_SECRET = SIGNING_SECRET;
    process.env.MCA_CALLBACK_TOKEN = CALLBACK_TOKEN;
    const { status, body } = await callSignedWith(SIGNING_SECRET);
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(runs).toBe(1);
  });

  it('[MCAKEY-AC-3] a call signed with the callback token is rejected and does not run', async () => {
    process.env.MCA_REQUEST_SIGNING_SECRET = SIGNING_SECRET;
    process.env.MCA_CALLBACK_TOKEN = CALLBACK_TOKEN;
    const { status, body } = await callSignedWith(CALLBACK_TOKEN);
    expect(status).toBe(403);
    expect(body.error.code).toBe('UNAUTHORIZED');
    expect(runs).toBe(0);
  });

  it('[MCAKEY-AC-3] without MCA_REQUEST_SIGNING_SECRET the callback token is not used as a fallback', async () => {
    delete process.env.MCA_REQUEST_SIGNING_SECRET;
    process.env.MCA_CALLBACK_TOKEN = CALLBACK_TOKEN;
    const { status } = await callSignedWith(CALLBACK_TOKEN);
    expect(status).toBe(500);
    expect(runs).toBe(0);
  });
});

describe('McaBackendClient — MCAKEY callback authorization', () => {
  it('[MCAKEY-AC-3] callbacks carry the callback token as Bearer, never the signing secret', async () => {
    process.env.MCA_REQUEST_SIGNING_SECRET = SIGNING_SECRET;
    process.env.MCA_CALLBACK_TOKEN = CALLBACK_TOKEN;
    const originalFetch = globalThis.fetch;
    const seen: Array<{ auth: string | null; all: string }> = [];
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({ auth: headers.get('authorization'), all: JSON.stringify([...headers.entries()]) + String(init?.body ?? '') });
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      const client = new McaBackendClient({
        callbackUrl: 'http://backend.test/mca/callback/grant',
        appId: 'app_1',
        mcaId: 'mca.test.secrets',
        callbackToken: process.env.MCA_CALLBACK_TOKEN,
      });
      await client.getSystemSecrets().catch(() => undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0].auth).toBe(`Bearer ${CALLBACK_TOKEN}`);
    expect(seen.every((r) => !r.all.includes(SIGNING_SECRET))).toBe(true);
  });
});
