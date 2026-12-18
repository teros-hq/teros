/**
 * The Station's tool-call wait (AASTN-REQ-19): a setting with the vendored
 * Station's 30 s as default, and a relay app that waits the MCA's own limit,
 * so a long relayed call (bash) is answered instead of a 504.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppEntry } from '@agentapps/station';
import { createApp } from '@agentapps/sdk';
import { MCA_MOVES, MCA_TOOL_CALL_MS, mcaMoveOf } from '@teros/shared';
import { type Db, MongoClient } from 'mongodb';
import { mcaApp } from './apps/mca-app';
import { readStationConfig, STATION_ENV, STATION_TOOL_CALL_TIMEOUT_ENV } from './config';
import { createTerosStation, type TerosStation } from './station';
import { terosHostKey } from './teros-host-keys';
import { applyToolCallTimeout, RELAY_MARGIN_MS, STATION_TOOL_CALL_MS, toolCallWaitMs } from './tool-call-timeout';

type Json = Record<string, any>;

const ENV = {
  [STATION_ENV.stationId]: 'stn_t',
  [STATION_ENV.publicUrl]: 'https://station.example.com',
  [STATION_ENV.host]: '127.0.0.1',
  [STATION_ENV.port]: '10031',
  [STATION_ENV.apiKey]: 'k',
  [STATION_ENV.homeWorkspaceId]: 'work_home',
  [STATION_ENV.objectStoragePath]: '/tmp/objects',
  [STATION_ENV.backendUrl]: 'http://backend:3000',
};

describe('AASTN-REQ-19 — the tool-call wait is a setting', () => {
  it('[AASTN-AC-35] unset, nothing is configured and the wait is the Station 30 s', () => {
    expect(readStationConfig(ENV).toolCallTimeoutMs).toBeUndefined();
    expect(STATION_TOOL_CALL_MS).toBe(30_000);
    expect(toolCallWaitMs('app.hello', 'tool_call')).toBe(30_000);
  });

  it('[AASTN-AC-35] set, it is read in ms; anything but a positive integer stops the start naming it', () => {
    expect(readStationConfig({ ...ENV, [STATION_TOOL_CALL_TIMEOUT_ENV]: ' 90000 ' }).toolCallTimeoutMs).toBe(90_000);
    for (const bad of ['abc', '0', '-5', '1.5']) {
      expect(() => readStationConfig({ ...ENV, [STATION_TOOL_CALL_TIMEOUT_ENV]: bad })).toThrow(
        STATION_TOOL_CALL_TIMEOUT_ENV,
      );
    }
  });

  it('[AASTN-AC-35] tool calls take the setting; a relay app waits at least the MCA limit; other messages keep 30 s', () => {
    expect(toolCallWaitMs('app.hello', 'tool_call', 90_000)).toBe(90_000);
    expect(mcaMoveOf('mca.teros.bash')?.mode).toBe('relay');
    expect(toolCallWaitMs('app.teros.bash', 'tool_call')).toBe(MCA_TOOL_CALL_MS + RELAY_MARGIN_MS);
    expect(toolCallWaitMs('app.teros.bash', 'tool_call', 600_000)).toBe(600_000);
    // datetime runs in the Station (handlers): the setting, not the MCA limit.
    expect(toolCallWaitMs('app.teros.datetime', 'tool_call')).toBe(30_000);
    expect(toolCallWaitMs('app.teros.bash', 'list_tools', 600_000)).toBe(30_000);
    expect(toolCallWaitMs('app.hello', 'session_open', 1)).toBe(30_000);
  });

  it('[AASTN-AC-35] a wait the Station sets itself is kept; a Station without sendAndWait fails at start', async () => {
    const waits: Array<number | undefined> = [];
    const fake = { sendAndWait: async (_m: unknown, _msg: unknown, t?: number) => waits.push(t) };
    applyToolCallTimeout(fake as never, 1_000);
    await (fake.sendAndWait as any)({ entry: { id: 'app.x' } }, { type: 'tool_call' });
    await (fake.sendAndWait as any)({ entry: { id: 'app.x' } }, { type: 'session_open' }, 10_000);
    await (fake.sendAndWait as any)({ entry: { id: 'app.teros.bash' } }, { type: 'tool_call' });
    expect(waits).toEqual([1_000, 10_000, MCA_TOOL_CALL_MS + RELAY_MARGIN_MS]);
    expect(() => applyToolCallTimeout({} as never)).toThrow('sendAndWait');
  });
});

describe('AASTN-REQ-19 — through the real Station', () => {
  const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
  const TOKEN = 'teros-timeout-key';
  const WS = 'work_timeout';
  const SLOW_MS = 400;
  let client: MongoClient;
  let db: Db;
  let dir: string;
  let station: TerosStation;
  let url: string;
  let backend: Server;
  let n = 0;

  /** A plain app whose one tool answers after SLOW_MS. */
  function slowApp(): AppEntry {
    const app = createApp({
      id: 'app.slow',
      version: '1.0.0',
      name: 'Slow',
      description: 'Answers late',
      author: { name: 'Teros', email: 'alice@teros.ai' },
      category: 'productivity',
      runtime: { transport: 'stdio', command: 'tsx', args: ['x.ts'] },
    } as Parameters<typeof createApp>[0]);
    app.tool('wait', {
      description: 'Waits',
      parameters: { type: 'object', properties: {} },
      handler: async () => {
        await new Promise((r) => setTimeout(r, SLOW_MS));
        return 'late';
      },
    });
    return {
      id: 'app.slow',
      version: '1.0.0',
      name: 'Slow',
      description: 'Answers late',
      factory: app.toFactory(),
      manifest: { ...app.toManifest(), permissions: {} },
    };
  }

  const post = async (path: string, key: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method: path.startsWith('/api/') ? 'PUT' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  const send = (key: string, type: string, fields: Json = {}) =>
    post('/messages', key, { id: `t${++n}`, type, timestamp: new Date().toISOString(), version: '2.0', ...fields });

  beforeAll(async () => {
    // Teros's relay route, answering a relayed bash call after SLOW_MS.
    backend = createServer(async (req, res) => {
      for await (const _ of req) void _;
      await new Promise((r) => setTimeout(r, SLOW_MS));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ output: 'long build done', isError: false }));
    });
    await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
    const backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;

    client = new MongoClient(MONGODB_URI);
    await client.connect();
    db = client.db(`aastn_timeout_${Date.now()}_${randomBytes(4).toString('hex')}`);
    dir = await mkdtemp(join(tmpdir(), 'aastn-timeout-'));
    await db.collection('workspaces').insertOne({ workspaceId: WS, name: WS });
    const now = new Date().toISOString();
    for (const [appId, mcaId, name] of [
      ['app_slow_ws', 'app.slow', 'slow'],
      ['app_bash_ws', 'app.teros.bash', 'bash'],
    ]) {
      await db.collection('apps').insertOne({
        appId,
        mcaId,
        ownerId: WS,
        ownerType: 'workspace',
        name,
        scope: 'shared',
        status: 'active',
        createdAt: now,
        updatedAt: now,
      });
    }
    station = await createTerosStation({
      moves: MCA_MOVES,
      config: {
        stationId: 'stn_timeout',
        publicUrl: 'https://station.example.com',
        host: '127.0.0.1',
        port: 0,
        apiKey: TOKEN,
        homeWorkspaceId: 'work_home',
        objectStoragePath: join(dir, 'objects'),
        backendUrl,
        // Shorter than the slow answers: a plain app gets cut, a relay app does not.
        toolCallTimeoutMs: 100,
      },
      db,
      encryptionKey: randomBytes(32),
      apps: [slowApp()],
    });
    url = (await station.server.start(0, '127.0.0.1')).url;
  });

  afterAll(async () => {
    station.directory.stop();
    await station.server.stop();
    await db.dropDatabase();
    await client.close();
    await rm(dir, { recursive: true, force: true });
    await new Promise((r) => backend.close(r));
  });

  async function callOn(installationId: string, tool: string) {
    const key = terosHostKey(TOKEN, WS);
    const session = await send(key, 'session_open', {
      installationId,
      tenant: { userId: 'user_pablo' },
      principal: { id: 'agent_a' },
    });
    expect(session.body.type).toBe('session_opened');
    return send(key, 'tool_call', {
      sessionId: session.body.sessionId,
      tool,
      arguments: { command: 'pnpm build' },
      context: { userId: 'user_pablo', installationId, agentId: 'agent_a', requestId: 'relay_long' },
    });
  }

  it('[AASTN-AC-35] past the configured wait a plain app is a 504; a relayed bash call is answered', async () => {
    const key = terosHostKey(TOKEN, WS);
    expect(
      (
        await send(key, 'initialize', {
          supportedVersions: ['2.0'],
          host: { name: 'teros', version: 'test' },
          capabilities: { directConnection: false, multiUser: true, approvals: true },
        })
      ).body.type,
    ).toBe('initialized');
    expect(
      (await post(`/api/policies/${encodeURIComponent('teros/agent_a')}`, key, { rules: [], defaultEffect: 'allow' }))
        .status,
    ).toBe(200);

    const cut = await callOn('app_slow_ws', 'wait');
    expect(cut.status).toBe(504);
    expect(String(cut.body.error)).toContain('Timeout after 100ms');

    const relayed = await callOn('app_bash_ws', 'bash');
    expect(relayed.status).toBe(200);
    expect(relayed.body.result).toBe('long build done');
  });
});
