import { afterEach, describe, expect, it } from 'bun:test';
import { verifyWsChallenge } from '@teros/shared';
import { WebSocketServer } from 'ws';
import { McaWebSocketClient } from '../src/websocket-client';

const SECRET = 'per-app-secret-preauth-0123456789';
const NONCE = 'cd'.repeat(32);

let server: WebSocketServer | undefined;
let client: McaWebSocketClient | undefined;

afterEach(() => {
  client?.disconnect();
  server?.close();
  client = undefined;
  server = undefined;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function startServer(opts: { challengeDelayMs: number; closeFirstWith?: number }) {
  const rec = { base: '', received: [] as string[][], connections: 0 };
  server = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => server!.once('listening', () => r()));
  server.on('connection', (ws) => {
    const index = rec.connections++;
    const frames: string[] = [];
    rec.received.push(frames);
    if (index === 0 && opts.closeFirstWith) {
      setTimeout(() => ws.close(opts.closeFirstWith, 'Authentication timeout'), 10);
      return;
    }
    ws.on('message', (data, isBinary) => {
      frames.push(isBinary ? '<binary>' : data.toString());
      const msg = isBinary ? {} : JSON.parse(data.toString());
      if (msg.type !== 'auth_response') {
        ws.close(4003, 'Invalid signature');
        return;
      }
      if (verifyWsChallenge({ appId: 'app_test', nonce: NONCE }, msg.signature, SECRET)) {
        ws.send(JSON.stringify({ type: 'connection_ack', appId: 'app_test', serverTime: Date.now() }));
      } else {
        ws.close(4003, 'Invalid signature');
      }
    });
    setTimeout(() => ws.send(JSON.stringify({ type: 'auth_challenge', appId: 'app_test', nonce: NONCE })), opts.challengeDelayMs);
  });
  const { port } = server.address() as { port: number };
  rec.base = `ws://127.0.0.1:${port}/mca?appId=app_test`;
  return rec;
}

describe('McaWebSocketClient — nothing goes out before the connection is acknowledged (MCACONN-REQ-6)', () => {
  it('[MCACONN-AC-6] messages and binary frames sent while the challenge is pending are refused locally, so the backend sees only the answer', async () => {
    const rec = await startServer({ challengeDelayMs: 80 });
    client = new McaWebSocketClient({ url: rec.base, secret: SECRET, reconnect: false });
    const connected = client.connect();
    await sleep(30);

    expect(client.sendHealthUpdate('ready')).toBe(false);
    expect(client.sendRaw({ type: 'pong', mcaTime: 1 })).toBe(false);
    expect(client.sendBinary(new Uint8Array([1, 2, 3]))).toBe(false);

    await connected;
    expect(rec.received[0].map((f) => JSON.parse(f).type)).toEqual(['auth_response']);
    expect(client.sendHealthUpdate('ready')).toBe(true);
  });

  it('[MCACONN-AC-6] an authentication timeout (4007) is retried with backoff and the next attempt connects', async () => {
    const rec = await startServer({ challengeDelayMs: 0, closeFirstWith: 4007 });
    client = new McaWebSocketClient({ url: rec.base, secret: SECRET, reconnectDelayMs: 20 });
    const connectedAgain = new Promise<void>((r) => client!.once('connected', () => r()));
    await client.connect().catch(() => undefined);
    await connectedAgain;

    expect(rec.connections).toBe(2);
    expect(client.sendHealthUpdate('ready')).toBe(true);
  });
});
