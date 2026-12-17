/**
 * MCA HTTP server — request integrity (MCASIG, TPV-02).
 *
 * Runs a real McaHttpServer on an ephemeral port and sends it signed tool
 * calls over HTTP. A tool counts its executions so each test can prove the
 * tool did, or did not, run.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { hashToolArguments, signRequest } from '@teros/shared';
import { McaHttpServer } from '../src/http-server';

const SECRET = 'b'.repeat(64);
const previousSecret = process.env.MCA_REQUEST_SIGNING_SECRET;
const previousRequire = process.env.MCA_REQUIRE_SIGNATURE;

let server: McaHttpServer;
let baseUrl: string;
const runs: Array<{ tool: string; args: Record<string, unknown> }> = [];
let seq = 0;

beforeAll(async () => {
  process.env.MCA_REQUEST_SIGNING_SECRET = SECRET;
  delete process.env.MCA_REQUIRE_SIGNATURE;
  server = new McaHttpServer({ id: 'mca.test.integrity', name: 'Integrity', version: '1.0.0', port: 0, host: '127.0.0.1' });
  for (const name of ['read-file', 'delete-file']) {
    server.tool(name, {
      description: name,
      parameters: { type: 'object', properties: {} },
      handler: async (args) => {
        runs.push({ tool: name, args });
        return `ran ${name}`;
      },
    });
  }
  await server.start();
  const address = (server as any).server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await server.stop();
  if (previousSecret === undefined) delete process.env.MCA_REQUEST_SIGNING_SECRET;
  else process.env.MCA_REQUEST_SIGNING_SECRET = previousSecret;
  if (previousRequire !== undefined) process.env.MCA_REQUIRE_SIGNATURE = previousRequire;
});

afterEach(() => {
  runs.length = 0;
});

interface SignedCall {
  tool: string;
  arguments: Record<string, unknown>;
  context: Record<string, unknown>;
}

function signedCall(
  tool: string,
  args: Record<string, unknown>,
  opts: { userId?: string; signedAt?: number; toolCallId?: string } = {},
): SignedCall {
  const context = {
    userId: opts.userId ?? 'user_1',
    workspaceId: 'ws_1',
    appId: 'app_1',
    toolCallId: opts.toolCallId ?? `tc_test_${++seq}`,
    signedAt: opts.signedAt ?? Date.now(),
  };
  const signature = signRequest({ ...context, tool, argsHash: hashToolArguments(args) }, SECRET);
  return { tool, arguments: args, context: { ...context, signature } };
}

async function send(call: SignedCall): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}/tools/call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: `req_${seq}`, type: 'tool_call', timestamp: new Date().toISOString(), version: '1.0', ...call }),
  });
  return { status: res.status, body: await res.json() };
}

describe('McaHttpServer — MCASIG request integrity', () => {
  it('[MCASIG-AC-5] a legitimate signed call runs and returns its result', async () => {
    const { status, body } = await send(signedCall('read-file', { path: '/workspace/a.txt' }));
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(runs).toEqual([{ tool: 'read-file', args: { path: '/workspace/a.txt' } }]);
  });

  it('[MCASIG-AC-5] two users of the same app, concurrently, both run', async () => {
    const [a, b] = await Promise.all([
      send(signedCall('read-file', { path: 'a' }, { userId: 'user_a' })),
      send(signedCall('read-file', { path: 'b' }, { userId: 'user_b' })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(runs.length).toBe(2);
  });

  it('[MCASIG-AC-1] an order signed for one tool is rejected for another and does not run', async () => {
    const call = signedCall('read-file', { path: '/workspace/a.txt' });
    const { status, body } = await send({ ...call, tool: 'delete-file' });
    expect(status).toBe(403);
    expect(body.error.code).toBe('UNAUTHORIZED');
    expect(runs).toEqual([]);
  });

  it('[MCASIG-AC-2] an order with arguments other than the signed ones is rejected', async () => {
    const call = signedCall('read-file', { path: '/workspace/a.txt' });
    const changed = await send({ ...call, arguments: { path: '/etc/shadow' } });
    const added = await send({ ...call, arguments: { path: '/workspace/a.txt', follow: true } });
    expect(changed.status).toBe(403);
    expect(added.status).toBe(403);
    expect(runs).toEqual([]);
  });

  it('[MCASIG-AC-2] the signed arguments in another key order are accepted', async () => {
    const call = signedCall('read-file', { a: 1, b: 2 });
    const { status } = await send({ ...call, arguments: { b: 2, a: 1 } });
    expect(status).toBe(200);
    expect(runs.length).toBe(1);
  });

  it('[MCASIG-AC-3] the same order sent twice runs once', async () => {
    const call = signedCall('read-file', { path: 'x' });
    const first = await send(call);
    const second = await send(call);
    expect(first.status).toBe(200);
    expect(second.status).toBe(403);
    expect(second.body.error.code).toBe('FORBIDDEN');
    expect(runs.length).toBe(1);
  });

  it('[MCASIG-AC-4] an order signed outside the time window is rejected in either direction', async () => {
    const past = await send(signedCall('read-file', { path: 'x' }, { signedAt: Date.now() - 6 * 60_000 }));
    const future = await send(signedCall('read-file', { path: 'x' }, { signedAt: Date.now() + 6 * 60_000 }));
    expect(past.status).toBe(403);
    expect(past.body.error.code).toBe('FORBIDDEN');
    expect(future.status).toBe(403);
    expect(runs).toEqual([]);
  });

  it('[MCASIG-AC-4] an order without signedAt is rejected as unsigned', async () => {
    const call = signedCall('read-file', { path: 'x' });
    const { signedAt: _drop, ...context } = call.context;
    const { status, body } = await send({ ...call, context });
    expect(status).toBe(403);
    expect(body.error.code).toBe('UNAUTHORIZED');
    expect(runs).toEqual([]);
  });

  it('[MCASIG-AC-3] a forged order does not consume the toolCallId of a later legitimate one', async () => {
    const legit = signedCall('read-file', { path: 'x' }, { toolCallId: 'tc_shared' });
    const forged = { ...legit, context: { ...legit.context, signature: 'f'.repeat(64) } };
    expect((await send(forged)).status).toBe(403);
    expect((await send(legit)).status).toBe(200);
    expect(runs.length).toBe(1);
  });
});
