/**
 * `mcaApp()` (AASTN-REQ-18): one MCA of the move table served as its
 * replacement, in `handlers` and `relay` mode, and the table itself.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { MCA_MOVES, type McaMove, mcaMoveOf, MOVED_MCAS_FLAG, relayAppIdOf, reportedMcaId } from '@teros/shared';
import { createTerosStation, type TerosStation } from '../station';
import { terosHostKey } from '../teros-host-keys';
import { MCA_RELAY_PATH, MCAS_DIR, mcaApp, mcaResultText, mcaToolsJson } from './mca-app';

type Json = Record<string, any>;

const TODO = mcaMoveOf('mca.teros.todo-list') as McaMove;
const FROZEN: string[] = JSON.parse(
  readFileSync(join(MCAS_DIR, '../packages/backend/tests/unit/fixtures/mca-ids-frozen.json'), 'utf8'),
);

/** One instance of an app entry, spawned from its factory as the Station does. */
function spawn(entry: Awaited<ReturnType<typeof mcaApp>>) {
  const waiting = new Map<string, (m: Json) => void>();
  let deliver: (m: Json) => void = () => {};
  entry.factory({
    send: (msg: unknown) => {
      const m = msg as Json;
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    },
    onMessage: (h: (m: unknown) => void) => {
      deliver = h as (m: Json) => void;
    },
  } as never);
  let n = 0;
  return (msg: Json): Promise<Json> =>
    new Promise((resolve) => {
      const id = `m_${++n}`;
      waiting.set(id, resolve);
      deliver({ id, version: '2.0', timestamp: new Date().toISOString(), sessionId: 's_test', ...msg });
    });
}

/** The app's tools must be the MCA's `tools.json`, field by field. */
function expectToolsJson(listed: Json[], mcaId: string) {
  const declared = JSON.parse(readFileSync(join(MCAS_DIR, mcaId, 'tools.json'), 'utf8')).tools as Json[];
  const exposed = declared.filter((t) => !t.name.startsWith('_'));
  expect(listed.map((t) => t.name)).toEqual(exposed.map((t) => t.name));
  for (const t of listed) {
    const m = exposed.find((x) => x.name === t.name)!;
    expect(t.description).toBe(m.description);
    expect(t.parameters).toEqual(m.inputSchema);
    expect(t.annotations).toEqual(m.annotations);
  }
}

describe('AASTN-REQ-18 — the move table', () => {
  it('[AASTN-AC-32] every line is an MCA of the frozen list, once, replaced by its app.teros (Teros) or app.mca (connector) id', () => {
    const ids = MCA_MOVES.map((m) => m.mcaId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((id) => !FROZEN.includes(id))).toEqual([]);
    for (const m of MCA_MOVES) {
      expect(m.appId).toBe(relayAppIdOf(m.mcaId));
      expect(m.appId).toBe(m.mcaId.startsWith('mca.teros.') ? m.mcaId.replace(/^mca\./, 'app.') : m.mcaId.replace(/^mca\./, 'app.mca.'));
      expect(existsSync(join(MCAS_DIR, m.mcaId, 'tools.json'))).toBe(existsSync(join(MCAS_DIR, m.mcaId, 'manifest.json')));
      if (m.mode === 'handlers') expect(typeof m.handlers).toBe('string');
    }
  });

  it('[AASTN-AC-32] relay ids are a subset of the frozen MCA ids', () => {
    const relay = MCA_MOVES.filter((m) => m.mode === 'relay').map((m) => m.mcaId);
    expect(relay.filter((id) => !FROZEN.includes(id))).toEqual([]);
    expect([TODO.mcaId].filter((id) => !FROZEN.includes(id))).toEqual([]);
  });

  it('[AASTN-AC-32] datetime is a handlers line with its own flag; a replacement reports its MCA id', () => {
    expect(mcaMoveOf('mca.teros.datetime')).toEqual({
      mcaId: 'mca.teros.datetime',
      appId: 'app.teros.datetime',
      mode: 'handlers',
      handlers: 'mca.teros.datetime/src/tools/index.ts',
      flag: 'agent-apps.moved.datetime',
      native: '@agentapps/app.teros.datetime',
    });
    expect(MOVED_MCAS_FLAG).toBe('agent-apps.moved');
    expect(reportedMcaId('app.teros.datetime')).toBe('mca.teros.datetime');
    expect(reportedMcaId('app.teros.core')).toBe('app.teros.core');
  });
});

describe('AASTN-REQ-18 — result text follows the kernel', () => {
  it('[AASTN-AC-33] a string as is, .output, content texts joined with a newline, nothing as empty, else 2-space JSON', () => {
    expect(mcaResultText('plain')).toBe('plain');
    expect(mcaResultText({ output: 'out', attachments: [] })).toBe('out');
    expect(
      mcaResultText({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }),
    ).toBe('a\nb');
    expect(mcaResultText(undefined)).toBe('');
    expect(mcaResultText({ ok: true })).toBe('{\n  "ok": true\n}');
  });
});

describe('AASTN-REQ-18 — handlers mode', () => {
  it('[AASTN-AC-32] every table line lists exactly its MCA tools.json', async () => {
    for (const move of MCA_MOVES.filter((m) => existsSync(join(MCAS_DIR, m.mcaId, 'manifest.json')))) {
      const send = spawn(await mcaApp(move, { backend: { url: 'http://127.0.0.1:9', token: 't' } }));
      expectToolsJson((await send({ type: 'list_tools' })).tools, move.mcaId);
    }
  });

  it('[AASTN-AC-32] the app takes its name, version and description from the MCA manifest', async () => {
    const entry = await mcaApp(mcaMoveOf('mca.teros.datetime')!);
    const manifest = JSON.parse(readFileSync(join(MCAS_DIR, 'mca.teros.datetime/manifest.json'), 'utf8'));
    expect([entry.id, entry.name, entry.version, entry.description]).toEqual([
      'app.teros.datetime',
      manifest.name,
      manifest.version,
      manifest.description,
    ]);
  });
});

describe('AASTN-REQ-18 — relay mode', () => {
  function relayApp(answer: (body: Json, init: RequestInit) => Response | Promise<Response>) {
    const seen: Array<{ url: string; auth: string | null; body: Json }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      seen.push({ url, auth: new Headers(init.headers).get('authorization'), body });
      return answer(body, init);
    }) as unknown as typeof fetch;
    const entry = mcaApp(TODO, { backend: { url: 'http://teros.test/', token: 'tok' }, fetchImpl });
    return { entry, seen };
  }

  it('[AASTN-AC-32] lists the MCA tools.json as they are, the internal health check included', async () => {
    const send = spawn(await relayApp(() => Response.json({})).entry);
    const listed = (await send({ type: 'list_tools' })).tools as Json[];
    expectToolsJson(listed, TODO.mcaId);
    expect(listed.map((t) => t.name)).toContain('-health-check');
    expect(mcaToolsJson(TODO.mcaId)).toHaveLength(listed.length);
  });

  it('[AASTN-AC-33] a call goes back to Teros with its relay id only, and answers the MCA text', async () => {
    const { entry, seen } = relayApp(() => Response.json({ output: 'node added', isError: false }));
    const send = spawn(await entry);
    const res = await send({
      type: 'tool_call',
      tool: 'add-node',
      arguments: { text: 'Buy milk' },
      context: { userId: 'user_x', installationId: 'app_1', agentId: 'agent_x', requestId: 'relay_abc' },
    });
    expect(res.success).toBe(true);
    expect(res.result).toBe('node added');
    expect(seen).toEqual([
      {
        url: `http://teros.test${MCA_RELAY_PATH}`,
        auth: 'Bearer tok',
        body: { relayId: 'relay_abc', tool: 'add-node', arguments: { text: 'Buy milk' } },
      },
    ]);
  });

  it('[AASTN-AC-33] an MCA error is the tool error, with the MCA text', async () => {
    const send = spawn(await relayApp(() => Response.json({ output: 'Error: Parent node not found', isError: true })).entry);
    const res = await send({ type: 'tool_call', tool: 'add-node', arguments: {}, context: { requestId: 'relay_x' } });
    expect(res.success).toBe(false);
    expect(res.error.message).toBe('Error: Parent node not found');
  });

  it('[AASTN-AC-33] with no relay id, or refused by Teros, nothing runs and the call fails', async () => {
    const { entry, seen } = relayApp(() => new Response('{"error":"Unknown"}', { status: 404 }));
    const send = spawn(await entry);
    const without = await send({ type: 'tool_call', tool: 'get-tree', arguments: {}, context: { userId: 'u' } });
    expect(without.success).toBe(false);
    expect(seen).toHaveLength(0);
    const refused = await send({ type: 'tool_call', tool: 'get-tree', arguments: {}, context: { requestId: 'relay_old' } });
    expect(refused.success).toBe(false);
    expect(refused.error.message).toContain('Teros answered 404');
  });

  it('[AASTN-AC-33] a cancel of the call aborts the relay request', async () => {
    let aborted = false;
    const { entry } = relayApp(
      (_body, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    );
    const send = spawn(await entry);
    const pending = send({ type: 'tool_call', tool: 'get-tree', arguments: {}, context: { requestId: 'relay_c' } });
    await new Promise((r) => setTimeout(r, 20));
    void send({ type: 'cancel', requestId: 'm_1' });
    const res = await pending;
    expect(aborted).toBe(true);
    expect(res.success).toBe(false);
  });
});

describe('AASTN-REQ-18 — relay through the real Station', () => {
  const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
  const TOKEN = 'teros-relay-key';
  const WS = 'work_relay';
  let client: MongoClient;
  let db: Db;
  let dir: string;
  let station: TerosStation;
  let url: string;
  let backend: Server;
  const relayed: Array<{ auth?: string; body: Json }> = [];
  let n = 0;

  const post = async (path: string, key: string, body: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method: path.startsWith('/api/') ? 'PUT' : 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Json };
  };
  const send = (key: string, type: string, fields: Json = {}) =>
    post('/messages', key, { id: `r${++n}`, type, timestamp: new Date().toISOString(), version: '2.0', ...fields });

  beforeAll(async () => {
    backend = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      relayed.push({ auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ output: 'the tree', isError: false }));
    });
    await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
    const backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;

    client = new MongoClient(MONGODB_URI);
    await client.connect();
    db = client.db(`aastn_relay_${Date.now()}_${randomBytes(4).toString('hex')}`);
    dir = await mkdtemp(join(tmpdir(), 'aastn-relay-'));
    await db.collection('workspaces').insertOne({ workspaceId: WS, name: WS });
    const now = new Date().toISOString();
    await db.collection('apps').insertOne({
      appId: 'app_todo_ws',
      mcaId: TODO.appId,
      ownerId: WS,
      ownerType: 'workspace',
      name: 'todo-list',
      scope: 'shared',
      status: 'active',
      createdAt: now,
      updatedAt: now,
    });
    station = await createTerosStation({
      moves: MCA_MOVES,
      config: {
        stationId: 'stn_relay',
        publicUrl: 'https://station.example.com',
        host: '127.0.0.1',
        port: 0,
        apiKey: TOKEN,
        homeWorkspaceId: 'work_home',
        objectStoragePath: join(dir, 'objects'),
        backendUrl,
      },
      db,
      encryptionKey: randomBytes(32),
      // todo-list's relay line of the table, built by the Station itself.
      apps: [],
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

  it('[AASTN-AC-33] the requestId the Host sends reaches the app and comes back to Teros as the relay id', async () => {
    const key = terosHostKey(TOKEN, WS);
    expect(station.server.appIds).toContain('app.teros.datetime');
    expect(
      (
        await send(key, 'initialize', {
          supportedVersions: ['2.0'],
          host: { name: 'teros', version: 'test' },
          capabilities: { directConnection: false, multiUser: true, approvals: true },
        })
      ).body.type,
    ).toBe('initialized');
    expect((await post(`/api/policies/${encodeURIComponent('teros/agent_a')}`, key, { rules: [], defaultEffect: 'allow' })).status).toBe(200);
    const session = await send(key, 'session_open', {
      installationId: 'app_todo_ws',
      tenant: { userId: 'user_pablo' },
      principal: { id: 'agent_a' },
    });
    expect(session.body.type).toBe('session_opened');
    const call = await send(key, 'tool_call', {
      sessionId: session.body.sessionId,
      tool: 'get-tree',
      arguments: { depth: 1 },
      context: { userId: 'user_pablo', installationId: 'app_todo_ws', agentId: 'agent_a', requestId: 'relay_from_teros' },
    });
    expect(call.body.result).toBe('the tree');
    expect(relayed).toEqual([
      {
        auth: `Bearer ${TOKEN}`,
        body: { relayId: 'relay_from_teros', tool: 'get-tree', arguments: { depth: 1 } },
      },
    ]);
  });
});
