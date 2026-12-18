/**
 * Test — McaWebSocketClient authenticates with an HMAC challenge-response and
 * never sends its secret (spec MCACONN-REQ-5, finding TRS-08).
 *
 * Runs against a real in-process `ws` server that behaves like the backend:
 * it sends auth_challenge, checks the answer with the same secret and only
 * then sends connection_ack. Every byte the client sends is recorded, so the
 * test can check what would travel the wire (what a proxy or a capture sees).
 */

import { afterEach, describe, expect, it } from 'bun:test';
import type { IncomingMessage } from 'node:http';
import { verifyWsChallenge } from '@teros/shared';
import { WebSocketServer } from 'ws';
import { McaWebSocketClient, createWebSocketClient } from '../src/websocket-client';

const SECRET = 'per-app-secret-0123456789abcdefghij';

let server: WebSocketServer | undefined;
let client: McaWebSocketClient | undefined;
const savedEnv = { url: process.env.MCA_WS_URL, secret: process.env.MCA_WS_SECRET };

afterEach(() => {
  client?.disconnect();
  server?.close();
  client = undefined;
  server = undefined;
  process.env.MCA_WS_URL = savedEnv.url;
  process.env.MCA_WS_SECRET = savedEnv.secret;
  if (savedEnv.url === undefined) delete process.env.MCA_WS_URL;
  if (savedEnv.secret === undefined) delete process.env.MCA_WS_SECRET;
});

interface Recorded {
  base: string;
  requests: IncomingMessage[];
  received: string[];
  verified: boolean[];
}

/** Backend-like server: challenge → verify → ack (or 4003). `challenge: false` acks at once (mock backends). */
async function startServer(opts: { secret?: string; challenge?: boolean } = {}): Promise<Recorded> {
  const rec: Recorded = { base: '', requests: [], received: [], verified: [] };
  server = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => server!.once('listening', () => r()));
  server.on('connection', (ws, req) => {
    rec.requests.push(req);
    const ack = () => ws.send(JSON.stringify({ type: 'connection_ack', appId: 'app_test', serverTime: Date.now() }));
    if (opts.challenge === false) {
      ack();
      return;
    }
    const nonce = 'ab'.repeat(32);
    ws.on('message', (data) => {
      const text = data.toString();
      rec.received.push(text);
      const msg = JSON.parse(text);
      if (msg.type !== 'auth_response') return;
      const ok = verifyWsChallenge({ appId: 'app_test', nonce }, msg.signature, opts.secret ?? SECRET);
      rec.verified.push(ok);
      if (ok) ack();
      else ws.close(4003, 'Invalid signature');
    });
    ws.send(JSON.stringify({ type: 'auth_challenge', appId: 'app_test', nonce }));
  });
  const { port } = server.address() as { port: number };
  rec.base = `ws://127.0.0.1:${port}/mca?appId=app_test`;
  return rec;
}

describe('McaWebSocketClient — HMAC challenge, secret never sent (MCACONN-REQ-5)', () => {
  it('[MCACONN-AC-5] answers the challenge and connects; URL, headers and messages carry no secret', async () => {
    const rec = await startServer();
    client = new McaWebSocketClient({ url: rec.base, secret: SECRET });
    await client.connect();

    expect(rec.verified).toEqual([true]);
    expect(rec.requests[0].url).toBe('/mca?appId=app_test');
    expect(rec.requests[0].headers.authorization).toBeUndefined();
    expect(JSON.stringify(rec.requests[0].headers)).not.toContain(SECRET);
    expect(rec.received.join('')).not.toContain(SECRET);
  });

  it('[MCACONN-AC-5] a legacy URL with &token= is stripped: the token reaches neither the URL nor any message', async () => {
    const rec = await startServer();
    client = new McaWebSocketClient({ url: `${rec.base}&token=legacy-token`, secret: SECRET });
    await client.connect();

    expect(rec.requests[0].url).toBe('/mca?appId=app_test');
    expect(rec.received.join('')).not.toContain('legacy-token');
  });

  it('[MCACONN-AC-5] createWebSocketClient reads MCA_WS_SECRET', async () => {
    const rec = await startServer();
    process.env.MCA_WS_URL = rec.base;
    process.env.MCA_WS_SECRET = SECRET;
    client = createWebSocketClient();
    await client.connect();

    expect(rec.verified).toEqual([true]);
  });

  it('[MCACONN-AC-5] a wrong secret is rejected by the server (4003)', async () => {
    const rec = await startServer({ secret: 'the-real-secret' });
    client = new McaWebSocketClient({ url: rec.base, secret: SECRET, reconnect: false });
    await expect(client.connect()).rejects.toThrow(/4003/);
    expect(rec.verified).toEqual([false]);
  });

  it('[MCACONN-AC-5] without MCA_WS_SECRET it does not authenticate and sends nothing', async () => {
    const rec = await startServer();
    client = new McaWebSocketClient({ url: rec.base, reconnect: false });
    await expect(client.connect()).rejects.toThrow();
    expect(rec.received).toEqual([]);
  });

  it('a backend that acks without a challenge (dev mocks) still connects', async () => {
    const rec = await startServer({ challenge: false });
    client = new McaWebSocketClient({ url: rec.base, secret: SECRET });
    await client.connect();
    expect(rec.requests.length).toBe(1);
  });
});
