import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { request } from 'node:http';
import { hashToolArguments, signRequest } from '@teros/shared';
import { McaHttpServer } from '../src/http-server';

const SECRET = 'c'.repeat(64);
const previousSecret = process.env.MCA_REQUEST_SIGNING_SECRET;
const previousRequire = process.env.MCA_REQUIRE_SIGNATURE;

let server: McaHttpServer;
let port: number;
const runs: string[] = [];
let seq = 0;

beforeAll(async () => {
  process.env.MCA_REQUEST_SIGNING_SECRET = SECRET;
  delete process.env.MCA_REQUIRE_SIGNATURE;
  server = new McaHttpServer({ id: 'mca.test.body', name: 'Body', version: '1.0.0', port: 0, host: '127.0.0.1' });
  server.tool('echo', {
    description: 'echo',
    parameters: { type: 'object', properties: {} },
    handler: async (args) => {
      runs.push('echo');
      return { length: String(args.content).length, content: args.content };
    },
  });
  server.tool('slow', {
    description: 'slow',
    parameters: { type: 'object', properties: {} },
    handler: async (args, ctx) => {
      runs.push('slow:start');
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, Number(args.ms));
        ctx.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      });
      runs.push('slow:done');
      return 'slow done';
    },
  });
  await server.start();
  port = (server as any).server.address().port;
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

function body(tool: string, args: Record<string, unknown>, toolCallId = `tc_body_${++seq}`): Buffer {
  const context = { userId: 'user_1', workspaceId: 'ws_1', appId: 'app_1', toolCallId, signedAt: Date.now() };
  const signature = signRequest({ ...context, tool, argsHash: hashToolArguments(args) }, SECRET);
  return Buffer.from(
    JSON.stringify({ id: `req_${seq}`, type: 'tool_call', timestamp: new Date().toISOString(), version: '1.0', tool, arguments: args, context: { ...context, signature } }),
    'utf8',
  );
}

function post(parts: Buffer[], opts: { abortAfterMs?: number } = {}): Promise<{ status: number; json: any } | 'aborted'> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/tools/call', method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', (e) => (opts.abortAfterMs ? resolve('aborted') : reject(e)));
    (async () => {
      for (const part of parts) {
        req.write(part);
        await new Promise((r) => setTimeout(r, 15));
      }
      req.end();
      if (opts.abortAfterMs) setTimeout(() => req.destroy(), opts.abortAfterMs);
    })();
  });
}

describe('McaHttpServer — multi-byte arguments split across TCP chunks (MCASIG-REQ-2)', () => {
  it('[MCASIG-AC-7] a signed call with > 64 KB of multi-byte text, cut in the middle of a character, verifies and arrives intact', async () => {
    const content = 'ñ€😀'.repeat(20_000);
    const raw = body('echo', { content });
    const euro = raw.indexOf(Buffer.from('€', 'utf8'), 70_000);
    const cut = euro + 1;
    const res = await post([raw.subarray(0, cut), raw.subarray(cut)]);

    expect(res).not.toBe('aborted');
    const { status, json } = res as { status: number; json: any };
    expect(status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.result.content === content).toBe(true);
  });
});

describe('McaHttpServer — a cancelled call does not burn its toolCallId (MCASIG-REQ-4)', () => {
  it('[MCASIG-AC-8] the retry of a call the client abandoned mid-run is accepted and runs', async () => {
    const raw = body('slow', { ms: 2_000 }, 'tc_cancelled');
    expect(await post([raw], { abortAfterMs: 50 })).toBe('aborted');
    await new Promise((r) => setTimeout(r, 50));
    expect(runs).toEqual(['slow:start']);

    const retry = await post([body('slow', { ms: 10 }, 'tc_cancelled')]);
    expect(retry).not.toBe('aborted');
    expect((retry as any).status).toBe(200);
    expect((retry as any).json.success).toBe(true);
    expect(runs).toEqual(['slow:start', 'slow:start', 'slow:done']);
  });

  it('[MCASIG-AC-8] a completed call stays refused as already processed', async () => {
    const first = await post([body('slow', { ms: 5 }, 'tc_completed')]);
    expect((first as any).status).toBe(200);
    const again = await post([body('slow', { ms: 5 }, 'tc_completed')]);
    expect((again as any).status).toBe(403);
    expect((again as any).json.error.code).toBe('FORBIDDEN');
    expect((again as any).json.error.message).toContain('already processed');
  });

  it('[MCASIG-AC-8] an attempt that arrives while the same call is still running is refused as running, not as processed, and does not start it twice', async () => {
    const running = post([body('slow', { ms: 300 }, 'tc_running')]);
    await new Promise((r) => setTimeout(r, 50));
    const second = await post([body('slow', { ms: 5 }, 'tc_running')]);
    expect((second as any).status).toBe(409);
    expect((second as any).json.error.message).toContain('still running');
    expect(((await running) as any).status).toBe(200);
    expect(runs.filter((r) => r === 'slow:start').length).toBe(1);
  });
});
