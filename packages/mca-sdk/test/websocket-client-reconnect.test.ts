/**
 * Test — McaWebSocketClient reconnects after a dropped socket, but not when the
 * backend says another connection owns the app (4003 retired token, 4005 replaced).
 *
 * Runs against a real in-process `ws` server so close codes travel the wire.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { McaWebSocketClient } from '../src/websocket-client';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let server: WebSocketServer | undefined;
let client: McaWebSocketClient | undefined;

afterEach(() => {
  client?.disconnect();
  server?.close();
  client = undefined;
  server = undefined;
});

/** Server that acks every connection and hands the socket to the test. */
async function startServer(): Promise<{ url: string; sockets: WebSocket[] }> {
  const sockets: WebSocket[] = [];
  server = new WebSocketServer({ port: 0 });
  await new Promise<void>((r) => server!.once('listening', () => r()));
  server.on('connection', (ws) => {
    sockets.push(ws);
    ws.send(JSON.stringify({ type: 'connection_ack', appId: 'app_test', serverTime: Date.now() }));
  });
  const { port } = server.address() as { port: number };
  return { url: `ws://127.0.0.1:${port}/mca?appId=app_test&token=t`, sockets };
}

function makeClient(url: string): McaWebSocketClient {
  return new McaWebSocketClient({ url, reconnectDelayMs: 10, maxReconnectDelayMs: 10 });
}

describe('McaWebSocketClient reconnection', () => {
  it('[MCACONN-AC-3] reconnects after the backend drops the socket', async () => {
    const { url, sockets } = await startServer();
    client = makeClient(url);
    await client.connect();

    sockets[0].close(4006, 'Pong timeout');
    await sleep(150);

    expect(sockets.length).toBe(2);
    expect(client.connected).toBe(true);
  });

  for (const [code, reason] of [
    [4005, 'Replaced by new connection'],
    [4003, 'Invalid token'],
  ] as const) {
    it(`[MCACONN-AC-3] does not reconnect after ${code} (${reason})`, async () => {
      const { url, sockets } = await startServer();
      client = makeClient(url);
      await client.connect();

      sockets[0].close(code, reason);
      await sleep(150);

      expect(sockets.length).toBe(1);
      expect(client.connected).toBe(false);
    });
  }
});
