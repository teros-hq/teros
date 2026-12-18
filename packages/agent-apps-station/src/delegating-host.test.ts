/**
 * The Teros backend as a delegating Host of the Teros Station, with the app it
 * serves (app.hello), over a real MongoDB (MONGODB_URI, throwaway database).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { hashApiKey } from '@agentapps/station';
import { MongoPolicyStore } from './mongo-policy-store';
import { servedApps } from './served-apps';
import { createTerosStation, type TerosStation } from './station';
import { TerosHostKeys, terosHostKey } from './teros-host-keys';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-principal-key';
const STATION_ID = 'stn_teros_delegating';
const WS_A = 'work_a';
const WS_B = 'work_b';

let client: MongoClient;
let db: Db;
let dir: string;
let station: TerosStation;
let url: string;
let counter = 0;

async function post(path: string, key: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${url}${path}`, {
    method: path.startsWith('/api/') ? 'PUT' : 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function message(type: string, fields: Record<string, unknown>) {
  return { id: `m${++counter}`, type, timestamp: new Date().toISOString(), version: '2.0', ...fields };
}

const send = (key: string, type: string, fields: Record<string, unknown> = {}) =>
  post('/messages', key, message(type, fields));

async function putPolicy(key: string, agentId: string, policy: Record<string, unknown>) {
  return post(`/api/policies/${encodeURIComponent(`teros/${agentId}`)}`, key, policy);
}

async function openAs(key: string, agentId: string, installationId: string) {
  return send(key, 'session_open', {
    installationId,
    tenant: { userId: 'user_pablo' },
    principal: { id: agentId },
  });
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(`aastn_delegating_${Date.now()}_${randomBytes(4).toString('hex')}`);
  dir = await mkdtemp(join(tmpdir(), 'aastn-delegating-'));
  for (const workspaceId of [WS_A, WS_B]) {
    await db.collection('workspaces').insertOne({ workspaceId, name: workspaceId });
  }
  const now = new Date().toISOString();
  await db.collection('apps').insertOne({
    appId: 'app_hello_a',
    mcaId: 'app.hello',
    ownerId: WS_A,
    ownerType: 'workspace',
    name: 'hello',
    scope: 'shared',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  station = await createTerosStation({
    config: {
      stationId: STATION_ID,
      publicUrl: 'https://station.example.com',
      host: '127.0.0.1',
      port: 0,
      apiKey: TOKEN,
      homeWorkspaceId: 'work_home',
      objectStoragePath: join(dir, 'objects'),
    backendUrl: 'http://127.0.0.1:9',
    },
    db,
    encryptionKey: randomBytes(32),
    apps: await servedApps(['@agentapps/app.hello']),
  });
  url = (await station.server.start(0, '127.0.0.1')).url;
});

afterAll(async () => {
  station.directory.stop();
  await station.server.stop();
  await db.dropDatabase();
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Teros Station — the Teros backend as a delegating Host', () => {
  const keyA = terosHostKey(TOKEN, WS_A);
  const keyB = terosHostKey(TOKEN, WS_B);

  it('derives one delegating key of the Principal teros per Teros workspace, and no other', async () => {
    const keys = new TerosHostKeys(TOKEN, () => [WS_A, WS_B]);
    expect(keyA).not.toBe(keyB);
    expect(keyA.startsWith('aak_')).toBe(true);
    const listed = await keys.list();
    expect(listed.map((k) => [k.principalId, k.workspaceId, k.delegates])).toEqual([
      ['teros', WS_A, true],
      ['teros', WS_B, true],
    ]);
    expect(await keys.getByHash('0'.repeat(64))).toBeNull();
    expect(terosHostKey('another-token', WS_A)).not.toBe(keyA);
    await expect(keys.create()).rejects.toThrow();
  });

  it('unknown keys read the workspaces again at most once per gap, and a workspace added since is still accepted', async () => {
    const known = [WS_A];
    let refreshes = 0;
    let created = false;
    const keys = new TerosHostKeys(TOKEN, () => known, async () => {
      refreshes++;
      if (created) known.push('work_late');
    }, 50);
    const started = Date.now();
    for (let i = 0; i < 20; i++) expect(await keys.getByHash(hashApiKey(`aak_garbage_${i}`))).toBeNull();
    const elapsed = Date.now() - started;
    expect(refreshes).toBeLessThanOrEqual(Math.ceil(elapsed / 50) + 1);

    created = true;
    const late = await keys.getByHash(hashApiKey(terosHostKey(TOKEN, 'work_late')));
    expect(late?.workspaceId).toBe('work_late');
  });

  it('[AASTN-AC-7] a call of agent A opens a Session whose Principal is A; agent B gets its own', async () => {
    expect((await send(keyA, 'initialize', {
      supportedVersions: ['2.0'],
      host: { name: 'teros', version: 'test' },
      capabilities: { directConnection: false, multiUser: true, approvals: true },
    })).body.type).toBe('initialized');

    // agentapps HOSTAPPR: a delegated Principal with no Policy gets no Session.
    const refused = await openAs(keyA, 'agent_a', 'app_hello_a');
    expect(refused.status).toBe(403);
    expect(refused.body.error.details.rule).toBe('no-policy');

    for (const agentId of ['agent_a', 'agent_b']) {
      const written = await putPolicy(keyA, agentId, { rules: [], defaultEffect: 'allow' });
      expect(written.status).toBe(200);
      expect(written.body.approver).toBe('host');
    }
    // Agent B may not use hello's greet: its call is evaluated under its own Policy.
    await putPolicy(keyA, 'agent_b', {
      rules: [{ id: 'r1', installation: 'app_hello_a', tool: 'greet', effect: 'deny' }],
    });

    const a = await openAs(keyA, 'agent_a', 'app_hello_a');
    expect(a.body.type).toBe('session_opened');
    const b = await openAs(keyA, 'agent_b', 'app_hello_a');
    expect(b.body.type).toBe('session_opened');

    const greetA = await send(keyA, 'tool_call', {
      sessionId: a.body.sessionId,
      tool: 'greet',
      arguments: { name: 'Teros' },
      context: { userId: 'user_pablo' },
    });
    expect(JSON.stringify(greetA.body)).toContain('Hello, Teros!');
    const greetB = await send(keyA, 'tool_call', {
      sessionId: b.body.sessionId,
      tool: 'greet',
      arguments: { name: 'Teros' },
      context: { userId: 'user_pablo' },
    });
    expect(greetB.status).toBe(403);
    expect(greetB.body.error.code).toBe('PERMISSION_DENIED');
  });

  it("the key of another workspace opens no Session on workspace A's installation", async () => {
    const other = await openAs(keyB, 'agent_a', 'app_hello_a');
    expect(other.status).toBe(404);
  });

  it('a workspace created a moment ago reads and writes its agent Policy at once, before the directory reads it', async () => {
    const wsNew = `work_new_${randomBytes(4).toString('hex')}`;
    await db.collection('workspaces').insertOne({ workspaceId: wsNew, name: wsNew });
    const keyNew = terosHostKey(TOKEN, wsNew);
    const path = `/api/policies/${encodeURIComponent('teros/agent_new')}`;

    const read = await fetch(`${url}${path}`, { headers: { authorization: `Bearer ${keyNew}` } });
    expect(read.status).toBe(404);
    const written = await putPolicy(keyNew, 'agent_new', { rules: [], defaultEffect: 'ask' });
    expect(written.status).toBe(200);
    const unknown = await fetch(`${url}${path}`, {
      headers: { authorization: `Bearer ${terosHostKey(TOKEN, 'work_never_created')}` },
    });
    expect(unknown.status).toBe(401);
  });

  it('an ask is answered APPROVAL_REQUIRED; approved, the same call runs once', async () => {
    await putPolicy(keyA, 'agent_a', {
      rules: [{ id: 'r1', installation: 'app_hello_a', tool: 'greet', effect: 'ask' }],
    });
    const session = await openAs(keyA, 'agent_a', 'app_hello_a');
    const call = {
      sessionId: session.body.sessionId,
      tool: 'greet',
      arguments: { name: 'Ana' },
      context: { userId: 'user_pablo' },
    };
    const asked = await send(keyA, 'tool_call', call);
    expect(asked.status).toBe(403);
    expect(asked.body.error.code).toBe('APPROVAL_REQUIRED');
    const { approvalId, expiresAt } = asked.body.error.details;
    expect(typeof approvalId).toBe('string');
    expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now());

    const decided = await fetch(`${url}/approvals/${approvalId}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${keyA}`, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(decided.status).toBe(200);
    const ran = await send(keyA, 'tool_call', { ...call, approvalId });
    expect(JSON.stringify(ran.body)).toContain('Hello, Ana!');
    const again = await send(keyA, 'tool_call', { ...call, approvalId });
    expect(again.status).toBe(403);
  });

  it("keeps the agents' Policies in the Teros database across a restart of the Station", async () => {
    const reopened = new MongoPolicyStore(db, STATION_ID);
    const policy = await reopened.get('teros/agent_a');
    expect(policy?.rules).toEqual([
      { id: 'r1', installation: 'app_hello_a', tool: 'greet', effect: 'ask' },
    ]);
    expect(await new MongoPolicyStore(db, 'stn_other').get('teros/agent_a')).toBeNull();
    expect(await reopened.remove('teros/agent_b')).toBe(true);
    expect(await reopened.get('teros/agent_b')).toBeNull();
  });
});
