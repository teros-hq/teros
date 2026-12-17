/**
 * McaConnectionManager — WS handshake (TER-456).
 *
 * Net over the MCA↔backend connection protocol: pending connections with an
 * ephemeral token, rejection codes 4001-4005, connection replace, disconnect and
 * reconnection. It is the handshake whose failure produces the documented
 * "Connection rejected: no pending connection" / stale Map of the smokes.
 *
 * The WebSocket fake is FAITHFUL to the real `ws` boundary: readyState mutates on
 * close, close(code, reason) records both, the `on()` handlers fire
 * with the real signature (`close` receives reason as a Buffer).
 */

import { describe, expect, it } from 'bun:test';
import { signWsChallenge } from '@teros/shared';
import { McaConnectionManager } from '../../src/services/mca-connection-manager';

// ─────────────────────────────────────────────────────────────────────────────
// Fakes faithful to the boundary
// ─────────────────────────────────────────────────────────────────────────────

class FakeWs {
  readyState = 1; // WebSocket.OPEN
  sent: string[] = [];
  closes: Array<{ code: number; reason: string }> = [];
  private handlers = new Map<string, Array<(...args: any[]) => void>>();

  send(payload: string): void {
    this.sent.push(payload);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code: code ?? 1000, reason: reason ?? '' });
    this.readyState = 3; // CLOSED — como el ws real tras close
  }

  on(event: string, cb: (...args: any[]) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(cb);
    this.handlers.set(event, list);
  }

  /** Fires an event as the real socket would (close → reason Buffer). */
  trigger(event: string, ...args: any[]): void {
    for (const cb of this.handlers.get(event) ?? []) cb(...args);
  }

  lastSentJson(): any {
    return JSON.parse(this.sent[this.sent.length - 1]);
  }
}

function makeDb(grants: Array<{ agentId: string; appId: string }> = []): any {
  return {
    collection: (name: string) => ({
      createIndex: async () => 'idx',
      countDocuments: async () => 0,
      find: (filter: any) => ({
        toArray: async () =>
          name === 'agent_app_access' ? grants.filter((g) => g.appId === filter.appId) : [],
      }),
      findOne: async () => null,
      insertOne: async () => ({}),
      updateOne: async () => ({}),
    }),
  };
}

function makeManager(opts?: {
  tokenExpiryMs?: number;
  authTimeoutMs?: number;
  grants?: Array<{ agentId: string; appId: string }>;
}) {
  return new McaConnectionManager(makeDb(opts?.grants), {
    tokenExpiryMs: opts?.tokenExpiryMs ?? 30_000,
    authTimeoutMs: opts?.authTimeoutMs ?? 10_000,
  });
}

/** Opens the socket as the WebSocketServer fires it; the URL carries only the appId. */
function open(manager: McaConnectionManager, appId: string | null): FakeWs {
  const ws = new FakeWs();
  const params = new URLSearchParams();
  if (appId !== null) params.set('appId', appId);
  const req = { url: `/mca?${params.toString()}`, headers: { host: 'localhost:10001' } };
  (manager as any).handleConnection(ws, req);
  return ws;
}

/** The auth_challenge the backend sent on this socket, if any. */
function challengeOf(ws: FakeWs): { type: string; appId: string; nonce: string } | undefined {
  return ws.sent.map((m) => JSON.parse(m)).find((m) => m.type === 'auth_challenge');
}

/** The MCA side: send a JSON message on the socket. */
function reply(ws: FakeWs, message: unknown): void {
  ws.trigger('message', Buffer.from(JSON.stringify(message)), false);
}

/**
 * Connects like a real MCA (MCACONN-REQ-5): open with appId only, then answer
 * the challenge with HMAC(secret, nonce). `secret === null` sends no answer.
 */
function connect(manager: McaConnectionManager, appId: string | null, secret: string | null): FakeWs {
  const ws = open(manager, appId);
  const challenge = challengeOf(ws);
  if (challenge && secret !== null && appId !== null) {
    reply(ws, { type: 'auth_response', signature: signWsChallenge({ appId, nonce: challenge.nonce }, secret) });
  }
  return ws;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ─────────────────────────────────────────────────────────────────────────────
// Handshake feliz
// ─────────────────────────────────────────────────────────────────────────────

describe('handshake — happy path', () => {
  it('valid pending + token → registered, ack sent, pending consumed, event emitted', () => {
    const manager = makeManager();
    const connected: string[] = [];
    manager.on('mca:connected', (appId: string) => connected.push(appId));

    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    expect(token.length).toBe(32);

    const ws = connect(manager, 'app_1', token);

    expect(ws.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
    expect(connected).toEqual(['app_1']);

    const ack = ws.lastSentJson();
    expect(ack).toEqual({
      type: 'connection_ack',
      appId: 'app_1',
      serverTime: expect.any(Number),
    });

    // The pending is consumed: a stranger without the token still gets 4002
    const ws2 = connect(manager, 'app_2', token);
    expect(ws2.closes).toEqual([{ code: 4002, reason: 'No pending connection' }]);
  });

  it('getConnection exposes the registered connection metadata', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', token);

    expect(manager.getConnection('app_1')).toEqual({
      appId: 'app_1',
      connectedAt: expect.any(Number),
      lastPingAt: undefined,
      lastPongAt: undefined,
      status: 'ready',
      subscriptionCount: 0,
    });
    expect(manager.getConnectedAppIds()).toEqual(['app_1']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Rechazos 4001-4004
// ─────────────────────────────────────────────────────────────────────────────

describe('handshake — rejections', () => {
  it('missing appId → 4001', () => {
    const manager = makeManager();
    expect(connect(manager, null, 'tok').closes).toEqual([{ code: 4001, reason: 'Missing appId' }]);
  });

  it('no pending connection → 4002 (the documented smoke-cycle code)', () => {
    const manager = makeManager();
    const ws = connect(manager, 'app_ghost', 'whatever');
    expect(ws.closes).toEqual([{ code: 4002, reason: 'No pending connection' }]);
    expect(manager.isConnected('app_ghost')).toBe(false);
  });

  it('token mismatch → 4003, pending stays usable with the right token', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const bad = connect(manager, 'app_1', 'wrong-token');
    expect(bad.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);

    // The pending is NOT consumed with an invalid token — the good one still connects.
    const good = connect(manager, 'app_1', token);
    expect(good.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
  });

  it('[MCACONN-AC-1] expired token → 4004 and the pending is deleted (next attempt → 4002)', async () => {
    const manager = makeManager({ tokenExpiryMs: 0 });
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    await sleep(5); // expiresAt = createdAt + 0 → ya pasado
    const ws = connect(manager, 'app_1', token);
    expect(ws.closes).toEqual([{ code: 4004, reason: 'Token expired' }]);

    const retry = connect(manager, 'app_1', token);
    expect(retry.closes).toEqual([{ code: 4002, reason: 'No pending connection' }]);
  });

  it('double-register invalidates the first token (4003 for token1, OK for token2)', () => {
    const manager = makeManager();
    const token1 = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const token2 = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    expect(token1).not.toBe(token2);

    const stale = connect(manager, 'app_1', token1);
    expect(stale.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);

    const fresh = connect(manager, 'app_1', token2);
    expect(fresh.closes).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Replace, disconnect and reconnection
// ─────────────────────────────────────────────────────────────────────────────

describe('replace and reconnection', () => {
  it('a new valid connection replaces the existing one (old gets 4005)', () => {
    const manager = makeManager();
    const tokenA = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const wsA = connect(manager, 'app_1', tokenA);

    const tokenB = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const wsB = connect(manager, 'app_1', tokenB);

    expect(wsA.closes).toEqual([{ code: 4005, reason: 'Replaced by new connection' }]);
    expect(wsB.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
  });

  it('REGRESSION: the stale close of a REPLACED socket must not evict the live connection', () => {
    // In real ws, close() fires the 'close' event ASYNCHRONOUSLY: the
    // close of the replaced socket A arrives AFTER registering B. If
    // handleDisconnect deletes by appId without checking socket identity,
    // B is left orphaned (stale Map: send() → false, setContext → no-op) with
    // its WS perfectly alive.
    const manager = makeManager();
    const disconnects: string[] = [];
    manager.on('mca:disconnected', (appId: string) => disconnects.push(appId));

    const tokenA = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const wsA = connect(manager, 'app_1', tokenA);
    const tokenB = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', tokenB);

    // The async close of socket A arrives (replaced)
    wsA.trigger('close', 4005, Buffer.from('Replaced by new connection'));

    // The LIVE connection (B) must stay registered and with no disconnected event.
    expect(manager.isConnected('app_1')).toBe(true);
    expect(manager.send('app_1', { type: 'ping', serverTime: 1 } as any)).toBe(true);
    expect(disconnects).toEqual([]);
  });

  it('a real disconnect of the LIVE socket evicts it and emits mca:disconnected', () => {
    const manager = makeManager();
    const disconnects: Array<{ appId: string; reason: string }> = [];
    manager.on('mca:disconnected', (appId: string, reason: string) =>
      disconnects.push({ appId, reason }),
    );

    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    ws.trigger('close', 1006, Buffer.from('container died'));

    expect(manager.isConnected('app_1')).toBe(false);
    expect(disconnects).toEqual([{ appId: 'app_1', reason: 'container died' }]);
  });

  it('[MCACONN-AC-1] the same process reconnects with its token after a dropped socket, past the pending expiry', async () => {
    const manager = makeManager({ tokenExpiryMs: 1 });
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws1 = connect(manager, 'app_1', token);
    ws1.trigger('close', 4006, Buffer.from('Pong timeout'));
    expect(manager.isConnected('app_1')).toBe(false);

    await sleep(10); // the pending token would have expired by now
    const ws2 = connect(manager, 'app_1', token);
    expect(ws2.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
    expect(ws2.lastSentJson().type).toBe('connection_ack');

    // ...and again, as many times as the socket drops
    ws2.trigger('close', 1006, Buffer.from(''));
    const ws3 = connect(manager, 'app_1', token);
    expect(ws3.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
  });

  it('[MCACONN-AC-1] a reconnection with the wrong token → 4003', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', token).trigger('close', 1006, Buffer.from(''));

    const bad = connect(manager, 'app_1', 'wrong-token');
    expect(bad.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);
    expect(manager.isConnected('app_1')).toBe(false);
  });

  it('[MCACONN-AC-1] a new spawn retires the previous token: the old process gets 4003, the new one connects', () => {
    const manager = makeManager();
    const oldToken = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', oldToken).trigger('close', 1006, Buffer.from(''));

    const newToken = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    expect(connect(manager, 'app_1', oldToken).closes).toEqual([
      { code: 4003, reason: 'Invalid signature' },
    ]);
    expect(connect(manager, 'app_1', newToken).closes).toEqual([]);

    // Once the new process connected, the old token stays dead
    expect(connect(manager, 'app_1', oldToken).closes).toEqual([
      { code: 4003, reason: 'Invalid signature' },
    ]);
  });

  it('reconnection after disconnect: new pending + new socket → connected again', () => {
    const manager = makeManager();
    const token1 = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws1 = connect(manager, 'app_1', token1);
    ws1.trigger('close', 1006, Buffer.from(''));
    expect(manager.isConnected('app_1')).toBe(false);

    // The respawn registers a new pending (handshake started by the backend)
    const token2 = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws2 = connect(manager, 'app_1', token2);
    expect(ws2.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// send / mensajes entrantes / contexto
// ─────────────────────────────────────────────────────────────────────────────

describe('send', () => {
  it('returns false for unknown appId and for non-OPEN sockets', () => {
    const manager = makeManager();
    expect(manager.send('app_ghost', { type: 'ping', serverTime: 1 } as any)).toBe(false);

    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);
    ws.readyState = 3; // socket cerrado por fuera, aún en el Map
    expect(manager.send('app_1', { type: 'ping', serverTime: 1 } as any)).toBe(false);
  });

  it('serialises the exact message to the socket when OPEN', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    const ok = manager.send('app_1', { type: 'ping', serverTime: 42 } as any);
    expect(ok).toBe(true);
    expect(ws.lastSentJson()).toEqual({ type: 'ping', serverTime: 42 });
  });
});

describe('incoming messages', () => {
  it('pong updates lastPongAt and status on the connection', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    // REAL protocol shape (WsPongSchema): mcaTime is required.
    ws.trigger(
      'message',
      Buffer.from(JSON.stringify({ type: 'pong', mcaTime: Date.now(), status: 'degraded' })),
    );

    const conn = manager.getConnection('app_1')!;
    expect(conn.lastPongAt).toBeGreaterThan(0);
    expect(conn.status).toBe('degraded');
  });

  it('malformed JSON from the MCA is contained (no throw, connection stays)', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    expect(() => ws.trigger('message', Buffer.from('{not json'))).not.toThrow();
    expect(manager.isConnected('app_1')).toBe(true);
  });

  it('event messages are re-emitted as mca:event with the appId attached', () => {
    const manager = makeManager();
    const events: any[] = [];
    manager.on('mca:event', (e: any) => events.push(e));

    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    // REAL protocol shape (WsMcaEventSchema): eventId/subscriptionId/data required.
    const event = {
      type: 'event',
      eventId: 'evt_1',
      subscriptionId: 'sub_1',
      eventType: 'email.received',
      data: { id: 'm1' },
    };
    ws.trigger('message', Buffer.from(JSON.stringify(event)));

    expect(events).toEqual([{ ...event, appId: 'app_1' }]);
  });
});

describe('setContext / resolveEffectiveAgentId', () => {
  it('setContext stores the agent context; resolve returns it directly', async () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', token);

    manager.setContext('app_1', { agentId: 'agent_ctx', channelId: 'ch_1' });
    const connection = (manager as any).connections.get('app_1');
    const resolved = await (manager as any).resolveEffectiveAgentId(connection);
    expect(resolved).toBe('agent_ctx');
  });

  it('without context: single grant resolves to that agent', async () => {
    const manager = makeManager({ grants: [{ agentId: 'agent_only', appId: 'app_1' }] });
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', token);

    const connection = (manager as any).connections.get('app_1');
    expect(await (manager as any).resolveEffectiveAgentId(connection)).toBe('agent_only');
  });

  it('multiple grants: a VALID hint wins, an invalid hint resolves to undefined', async () => {
    const grants = [
      { agentId: 'agent_a', appId: 'app_1' },
      { agentId: 'agent_b', appId: 'app_1' },
    ];
    const manager = makeManager({ grants });
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', token);
    const connection = (manager as any).connections.get('app_1');

    expect(await (manager as any).resolveEffectiveAgentId(connection, 'agent_b')).toBe('agent_b');
    expect(await (manager as any).resolveEffectiveAgentId(connection, 'agent_intruso')).toBeUndefined();
    expect(await (manager as any).resolveEffectiveAgentId(connection)).toBeUndefined();
  });

  it('setContext on an unknown appId is a no-op', () => {
    const manager = makeManager();
    expect(() => manager.setContext('app_ghost', { agentId: 'x' })).not.toThrow();
  });
});

describe('heartbeat — pingAllConnections', () => {
  it('sends ping with serverTime and records lastPingAt on every connection', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    (manager as any).pingAllConnections();

    expect(ws.lastSentJson()).toEqual({ type: 'ping', serverTime: expect.any(Number) });
    const conn = (manager as any).connections.get('app_1');
    expect(conn.lastPingAt).toBeGreaterThan(0);
  });

  it('closes a connection with 4006 when the last pong is older than ping+pong timeout', () => {
    const manager = new McaConnectionManager(makeDb(), {
      pingIntervalMs: 100,
      pongTimeoutMs: 50,
    });
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    // Simular un ciclo previo de ping/pong ya viejo (>150ms de silencio)
    const conn = (manager as any).connections.get('app_1');
    conn.lastPingAt = Date.now() - 1_000;
    conn.lastPongAt = Date.now() - 1_000;

    (manager as any).pingAllConnections();

    expect(ws.closes).toEqual([{ code: 4006, reason: 'Pong timeout' }]);
  });

  it('a connection with a RECENT pong is pinged again, not closed', () => {
    const manager = new McaConnectionManager(makeDb(), {
      pingIntervalMs: 100,
      pongTimeoutMs: 50,
    });
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    const ws = connect(manager, 'app_1', token);

    const conn = (manager as any).connections.get('app_1');
    conn.lastPingAt = Date.now() - 10;
    conn.lastPongAt = Date.now() - 10;

    (manager as any).pingAllConnections();

    expect(ws.closes).toEqual([]);
    expect(ws.lastSentJson().type).toBe('ping');
  });
});

describe('getStatus', () => {
  it('returns the exact aggregate shape', () => {
    const manager = makeManager();
    const token = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');
    connect(manager, 'app_1', token);

    expect(manager.getStatus()).toEqual({
      connectedCount: 1,
      connections: [
        {
          appId: 'app_1',
          connectedAt: expect.any(Number),
          lastPongAt: undefined,
          status: 'ready',
        },
      ],
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// HMAC challenge-response (MCACONN-REQ-5, TRS-08)
// ─────────────────────────────────────────────────────────────────────────────

describe('handshake — HMAC challenge, no secret on the wire (MCACONN-REQ-5)', () => {
  it('[MCACONN-AC-5] the first message is an auth_challenge with a fresh nonce; nothing else before the answer', () => {
    const manager = makeManager();
    manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = open(manager, 'app_1');

    expect(ws.sent.length).toBe(1);
    const challenge = challengeOf(ws)!;
    expect(challenge.appId).toBe('app_1');
    expect(challenge.nonce).toMatch(/^[0-9a-f]{64}$/);
    expect(manager.isConnected('app_1')).toBe(false);

    const other = open(manager, 'app_1');
    expect(challengeOf(other)!.nonce).not.toBe(challenge.nonce);
  });

  it('[MCACONN-AC-5] the right HMAC connects; the secret itself never appears in what the backend sends', () => {
    const manager = makeManager();
    const secret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = connect(manager, 'app_1', secret);

    expect(ws.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
    expect(ws.lastSentJson().type).toBe('connection_ack');
    expect(ws.sent.join('')).not.toContain(secret);
  });

  it('[MCACONN-AC-5] a captured answer cannot be replayed on a new connection (new nonce) → 4003', () => {
    const manager = makeManager();
    const secret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const first = open(manager, 'app_1');
    const captured = signWsChallenge({ appId: 'app_1', nonce: challengeOf(first)!.nonce }, secret);
    reply(first, { type: 'auth_response', signature: captured });
    first.trigger('close', 1006, Buffer.from(''));

    const attacker = open(manager, 'app_1');
    reply(attacker, { type: 'auth_response', signature: captured });

    expect(attacker.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);
    expect(manager.isConnected('app_1')).toBe(false);
  });

  it('[MCACONN-AC-5] an HMAC made for another appId is rejected → 4003', () => {
    const manager = makeManager();
    const secret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = open(manager, 'app_1');
    const nonce = challengeOf(ws)!.nonce;
    reply(ws, { type: 'auth_response', signature: signWsChallenge({ appId: 'app_2', nonce }, secret) });

    expect(ws.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);
  });

  it('[MCACONN-AC-5] sending the secret itself as the answer is rejected → 4003', () => {
    const manager = makeManager();
    const secret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const plain = open(manager, 'app_1');
    reply(plain, { type: 'auth_response', signature: secret });
    expect(plain.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);

    expect(connect(manager, 'app_1', secret).closes).toEqual([]);
  });

  it('[MCACONN-AC-6] frames sent before the answer are ignored, and the answer after them still connects', () => {
    const manager = makeManager();
    const secret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = open(manager, 'app_1');
    const nonce = challengeOf(ws)!.nonce;
    reply(ws, { type: 'health_update', status: 'ready' });
    reply(ws, { type: 'pong', mcaTime: 1 });
    ws.trigger('message', Buffer.from([1, 2, 3]), true);
    expect(ws.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(false);

    reply(ws, { type: 'auth_response', signature: signWsChallenge({ appId: 'app_1', nonce }, secret) });
    expect(ws.closes).toEqual([]);
    expect(manager.isConnected('app_1')).toBe(true);
  });

  it('[MCACONN-AC-6] only non-answers until the timeout → 4007, which the SDK retries', async () => {
    const manager = makeManager({ authTimeoutMs: 20 });
    manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = open(manager, 'app_1');
    reply(ws, { type: 'pong', mcaTime: 1 });
    await sleep(40);

    expect(ws.closes).toEqual([{ code: 4007, reason: 'Authentication timeout' }]);
  });

  it('[MCACONN-AC-5] a token in the URL is ignored: without the answer the socket is closed (4007)', async () => {
    const manager = makeManager({ authTimeoutMs: 20 });
    const secret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = new FakeWs();
    const req = { url: `/mca?appId=app_1&token=${secret}`, headers: { host: 'localhost:10001' } };
    (manager as any).handleConnection(ws, req);
    await sleep(40);

    expect(ws.closes).toEqual([{ code: 4007, reason: 'Authentication timeout' }]);
    expect(manager.isConnected('app_1')).toBe(false);
  });

  it('[MCACONN-AC-5] a secret retired by a new spawn while the answer is in flight → 4003', () => {
    const manager = makeManager();
    const oldSecret = manager.registerPendingConnection('app_1', 'mca.test', 'user_1');

    const ws = open(manager, 'app_1');
    const nonce = challengeOf(ws)!.nonce;
    manager.registerPendingConnection('app_1', 'mca.test', 'user_1'); // respawn
    reply(ws, { type: 'auth_response', signature: signWsChallenge({ appId: 'app_1', nonce }, oldSecret) });

    expect(ws.closes).toEqual([{ code: 4003, reason: 'Invalid signature' }]);
    expect(manager.isConnected('app_1')).toBe(false);
  });
});
