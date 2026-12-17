/**
 * app.teros.core and the Bindings of the Teros Station (AASTN-REQ-12, AASTN-REQ-13),
 * over a real MongoDB (MONGODB_URI, throwaway database) and a stand-in backend.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppEntry } from '@agentapps/station';
import { type Db, MongoClient } from 'mongodb';
import { MCA_MOVES } from '@teros/shared';
import { fetchAgents, TEROS_CORE_APP_ID } from './apps/teros-core';
import type { StationConfig } from './config';
import { BINDINGS_COLLECTION, MongoBindingStore } from './mongo-binding-store';
import { createTerosStation, type TerosStation } from './station';
import { terosHostKey } from './teros-host-keys';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-principal-key';
const HOME = 'work_home';
const WS = 'work_company';
type Json = Record<string, any>;

let client: MongoClient;
let db: Db;
let dir: string;
let station: TerosStation;
let url: string;
let backend: Server;
let backendUrl: string;
const backendCalls: Array<{ auth?: string; body: Json }> = [];
let backendStatus = 200;

/** Its tool `who` asks its `agents` requirement for `list-agents`, or for the tool it is told, and returns the answer. */
const consumer: AppEntry = {
  id: 'app.consumer',
  version: '1.0.0',
  name: 'Consumer',
  manifest: {
    id: 'app.consumer',
    version: '1.0.0',
    permissions: { intents: true },
    requires: [{ name: 'agents', tools: ['list-agents', 'list-work'], suggest: TEROS_CORE_APP_ID, optional: true }],
  },
  factory: (transport) => {
    const waiting = new Map<string, Json>();
    let n = 0;
    transport.onMessage((msg) => {
      const m = msg as Json;
      const base = { timestamp: new Date().toISOString(), version: '2.0', sessionId: m.sessionId };
      if (m.type === 'initialize') {
        transport.send({ ...base, id: m.id, type: 'initialized', protocolVersion: '2.0', app: { id: 'app.consumer', version: '1.0.0' } } as never);
      }
      if (m.type === 'session_open') {
        transport.send({ ...base, id: m.id, type: 'session_opened', sessionId: `s_${m.id}` } as never);
      }
      if (m.type === 'list_tools') {
        transport.send({ ...base, id: m.id, type: 'tools_list', tools: [{ name: 'who' }] } as never);
      }
      if (m.type === 'tool_call') {
        const requestId = `req-${++n}`;
        waiting.set(requestId, m);
        transport.send({
          ...base,
          id: `ic-${n}`,
          type: 'intent_call',
          requestId,
          binding: 'agents',
          tool: m.arguments?.tool ?? 'list-agents',
          arguments: m.arguments?.arguments ?? { ids: ['agent_clara'] },
        } as never);
      }
      if (m.type === 'intent_result') {
        const call = waiting.get(m.requestId);
        if (!call) return;
        transport.send({
          ...base,
          id: call.id,
          type: 'tool_result',
          success: true,
          result: { success: m.success, result: m.result, error: m.error },
        } as never);
      }
    });
  },
};

function installed(appId: string, mcaId: string) {
  const now = new Date().toISOString();
  return { appId, mcaId, ownerId: WS, ownerType: 'workspace', name: appId, status: 'active', createdAt: now, updatedAt: now };
}

async function send(type: string, fields: Json): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${url}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${terosHostKey(TOKEN, WS)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: `m_${randomBytes(4).toString('hex')}`, type, timestamp: new Date().toISOString(), version: '2.0', ...fields }),
  });
  return { status: res.status, body: (await res.json()) as Json };
}

async function who(args: Json = {}, openedAs = 'user_pablo'): Promise<Json> {
  const opened = await send('session_open', { installationId: 'app_cos', tenant: { userId: openedAs, workspaceId: WS } });
  expect(opened.body.type).toBe('session_opened');
  const called = await send('tool_call', {
    sessionId: opened.body.sessionId,
    tool: 'who',
    arguments: args,
    context: { userId: 'user_pablo', workspaceId: WS, installationId: 'app_cos' },
  });
  return called.body.result as Json;
}

beforeAll(async () => {
  backend = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    backendCalls.push({ auth: req.headers.authorization, body });
    res.writeHead(backendStatus, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        backendStatus === 200
          ? { agents: [{ id: 'agent_clara', name: 'Clara', role: 'CEO', avatarUrl: 'https://cdn.test/clara.png' }] }
          : { error: 'down' },
      ),
    );
  });
  await new Promise<void>((r) => backend.listen(0, '127.0.0.1', r));
  backendUrl = `http://127.0.0.1:${(backend.address() as { port: number }).port}`;

  client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(`aastn_core_${Date.now()}_${randomBytes(4).toString('hex')}`);
  dir = await mkdtemp(join(tmpdir(), 'aastn-core-'));
  await db.collection('workspaces').insertMany([{ workspaceId: HOME }, { workspaceId: WS }]);
  await db.collection('apps').insertMany([installed('app_cos', 'app.consumer'), installed('app_core', TEROS_CORE_APP_ID)]);

  const config: StationConfig = {
    stationId: 'stn_teros_test',
    publicUrl: 'https://station.example.com',
    host: '127.0.0.1',
    port: 0,
    apiKey: TOKEN,
    homeWorkspaceId: HOME,
    objectStoragePath: join(dir, 'objects'),
    backendUrl,
  };
  station = await createTerosStation({ config, db, encryptionKey: randomBytes(32), apps: [consumer], moves: MCA_MOVES });
  url = (await station.server.start(0, '127.0.0.1')).url;
});

afterAll(async () => {
  station.directory.stop();
  await station.server.stop();
  await db.dropDatabase();
  await client.close();
  backend.close();
  await rm(dir, { recursive: true, force: true });
});

describe('app.teros.core', () => {
  it('[AASTN-AC-17] reads the agents from the backend with the Station key, for the workspace asked', async () => {
    backendCalls.length = 0;
    const agents = await fetchAgents({ url: backendUrl, token: TOKEN }, WS, ['agent_clara']);
    expect(agents[0]).toMatchObject({ id: 'agent_clara', name: 'Clara' });
    expect(backendCalls).toEqual([{ auth: `Bearer ${TOKEN}`, body: { workspaceId: WS, ids: ['agent_clara'] } }]);
  });

  it('[AASTN-AC-17] a backend error is an error, never an empty list', async () => {
    backendStatus = 503;
    await expect(fetchAgents({ url: backendUrl, token: TOKEN }, WS)).rejects.toThrow('503');
    backendStatus = 200;
  });

  it('[AASTN-AC-16] an installation gets the Permissions its manifest declares', () => {
    const cos = station.directory.listInstallations().find((i) => i.installationId === 'app_cos');
    expect(cos?.permissions).toEqual({ intents: true });
  });

  it('[AASTN-AC-18] the Teros Station serves app.teros.core next to the Apps it is given', () => {
    expect(station.server.appIds).toContain(TEROS_CORE_APP_ID);
  });

  it('[AASTN-AC-32] served once, with list-agents and the tools of mca.teros.core joined to it', async () => {
    expect(station.server.appIds.filter((id) => id === TEROS_CORE_APP_ID)).toHaveLength(1);
    const opened = await send('session_open', { installationId: 'app_core', tenant: { userId: 'user_pablo', workspaceId: WS } });
    const listed = await send('list_tools', { sessionId: opened.body.sessionId });
    const names = (listed.body.tools as Json[]).map((t) => t.name);
    expect(names).toHaveLength(46);
    expect(names).toEqual(expect.arrayContaining(['list-agents', 'list-work', 'create-agent', 'skill-get-agent-skills']));
  });
});

describe('Bindings of the Teros Station', () => {
  it('[AASTN-AC-19] unbound: the intent is refused as unbound and the backend is not called', async () => {
    backendCalls.length = 0;
    const answer = await who();
    expect(answer).toMatchObject({ success: false, error: { details: { reason: 'unbound', optional: true } } });
    expect(backendCalls).toEqual([]);
  });

  it('[AASTN-AC-19] bound in the Teros database: the intent reaches exactly that app.teros.core', async () => {
    await db.collection(BINDINGS_COLLECTION).insertOne({
      stationId: 'stn_teros_test',
      installationId: 'app_cos',
      bindingName: 'agents',
      targetInstallationId: 'app_core',
      boundAt: new Date().toISOString(),
    });
    backendCalls.length = 0;
    const answer = await who();
    expect(answer).toMatchObject({ success: true, result: { agents: [{ id: 'agent_clara', name: 'Clara' }] } });
    expect(backendCalls).toEqual([{ auth: `Bearer ${TOKEN}`, body: { workspaceId: WS, ids: ['agent_clara'] } }]);
  });

  it('[AAWORK-AC-1] [AAWORK-AC-4] list-work is asked for the person of the Session, and for nobody when an agent opened it', async () => {
    backendCalls.length = 0;
    const work = { tool: 'list-work', arguments: { closedSince: 5 } };
    expect((await who(work)).success).toBe(true);
    expect((await who(work, 'system')).success).toBe(true);
    expect(backendCalls).toEqual([
      { auth: `Bearer ${TOKEN}`, body: { workspaceId: WS, userId: 'user_pablo', closedSince: 5 } },
      { auth: `Bearer ${TOKEN}`, body: { workspaceId: WS, closedSince: 5 } },
    ]);
    backendStatus = 503;
    const failed = await who(work);
    backendStatus = 200;
    expect(failed.success).toBe(false);
    expect(JSON.stringify(failed.error)).toContain('503');
  });

  it('[AASTN-AC-19] bound and the backend fails: the failure reaches the App', async () => {
    backendStatus = 500;
    const answer = await who();
    backendStatus = 200;
    expect(answer.success).toBe(false);
    expect(JSON.stringify(answer.error)).toContain('500');
  });

  it('[AASTN-AC-19] bound to an app.teros.core that was uninstalled: refused, never another one', async () => {
    await db.collection('apps').insertOne({ ...installed('app_core_2', TEROS_CORE_APP_ID) });
    await db.collection('apps').deleteOne({ appId: 'app_core' });
    backendCalls.length = 0;
    const answer = await who();
    expect(answer).toMatchObject({ success: false, error: { details: { reason: 'target_missing', targetInstallationId: 'app_core' } } });
    expect(backendCalls).toEqual([]);
  });

  it('[AASTN-AC-20] the store writes through to MongoDB and reads it back', async () => {
    const store = new MongoBindingStore(db, 'stn_other');
    store.set({ installationId: 'a', bindingName: 'agents', targetInstallationId: 'b', boundAt: 't' });
    await store.flush();
    const again = new MongoBindingStore(db, 'stn_other');
    await again.refresh();
    expect(again.list()).toEqual([{ installationId: 'a', bindingName: 'agents', targetInstallationId: 'b', boundAt: 't' }]);
    again.removeAllFor('b');
    await again.flush();
    await store.refresh();
    expect(store.list()).toEqual([]);
  });
});
