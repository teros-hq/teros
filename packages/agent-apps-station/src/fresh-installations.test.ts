/**
 * A Session opened for an Installation Teros created after the directory's
 * last read gets that Installation's App (AASTN-REQ-4), through the real
 * Teros Station over a real MongoDB (MONGODB_URI, throwaway database).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppEntry } from '@agentapps/station';
import { type Db, MongoClient } from 'mongodb';
import type { StationConfig } from './config';
import { openedInstallation } from './fresh-installations';
import { createTerosStation, type TerosStation } from './station';
import { terosHostKey } from './teros-host-keys';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-principal-key';
const HOME = 'work_home';
const WS = 'work_fresh';
type Json = Record<string, any>;

let client: MongoClient;
let db: Db;
let dir: string;
let station: TerosStation;
let url: string;

/** An App with one tool, named after it. */
function app(id: string, tool: string): AppEntry {
  return {
    id,
    version: '1.0.0',
    name: id,
    manifest: { id, version: '1.0.0' },
    factory: (transport) => {
      transport.onMessage((msg) => {
        const m = msg as Json;
        const base = { timestamp: new Date().toISOString(), version: '2.0', sessionId: m.sessionId };
        if (m.type === 'initialize') {
          transport.send({ ...base, id: m.id, type: 'initialized', protocolVersion: '2.0', app: { id, version: '1.0.0' } } as never);
        }
        if (m.type === 'session_open') {
          transport.send({ ...base, id: m.id, type: 'session_opened', sessionId: `s_${m.id}` } as never);
        }
        if (m.type === 'list_tools') {
          transport.send({ ...base, id: m.id, type: 'tools_list', tools: [{ name: tool }] } as never);
        }
      });
    },
  };
}

function installed(appId: string, mcaId: string) {
  const now = new Date().toISOString();
  return { appId, mcaId, ownerId: WS, ownerType: 'workspace', name: appId, status: 'active', createdAt: now, updatedAt: now };
}

async function send(type: string, fields: Json): Promise<Json> {
  const res = await fetch(`${url}/messages`, {
    method: 'POST',
    headers: { authorization: `Bearer ${terosHostKey(TOKEN, WS)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: `m_${randomBytes(4).toString('hex')}`, type, timestamp: new Date().toISOString(), version: '2.0', ...fields }),
  });
  return (await res.json()) as Json;
}

async function toolsOf(installationId: string): Promise<string[]> {
  const opened = await send('session_open', { installationId, tenant: { userId: 'user_1', workspaceId: WS } });
  expect(opened.type).toBe('session_opened');
  const listed = await send('list_tools', { sessionId: opened.sessionId });
  return (listed.tools as Json[]).map((t) => t.name);
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(`aastn_fresh_${Date.now()}_${randomBytes(4).toString('hex')}`);
  dir = await mkdtemp(join(tmpdir(), 'aastn-fresh-'));
  await db.collection('workspaces').insertMany([{ workspaceId: HOME }, { workspaceId: WS }]);
  await db.collection('apps').insertOne(installed('app_first_inst', 'app.first'));
  const config: StationConfig = {
    stationId: 'stn_teros_fresh',
    publicUrl: 'https://station.example.com',
    host: '127.0.0.1',
    port: 0,
    apiKey: TOKEN,
    homeWorkspaceId: HOME,
    objectStoragePath: join(dir, 'objects'),
    backendUrl: 'http://127.0.0.1:1',
  };
  station = await createTerosStation({
    config,
    db,
    encryptionKey: randomBytes(32),
    apps: [app('app.first', 'first-tool'), app('app.second', 'second-tool')],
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

describe('an Installation created after the directory was read', () => {
  it('reads the installation a session_open names', () => {
    expect(openedInstallation(JSON.stringify({ type: 'session_open', installationId: 'app_x' }))).toBe('app_x');
    expect(openedInstallation(JSON.stringify({ type: 'list_tools', installationId: 'app_x' }))).toBeUndefined();
    expect(openedInstallation('not json')).toBeUndefined();
  });

  it('[AASTN-REQ-4] its first Session gets its own App, not the first App the Station serves', async () => {
    expect(await toolsOf('app_first_inst')).toEqual(['first-tool']);
    // Teros creates the installation now; the directory has not read it yet.
    await db.collection('apps').insertOne(installed('app_second_inst', 'app.second'));
    expect(station.directory.listInstallations().some((i) => i.installationId === 'app_second_inst')).toBe(false);
    expect(await toolsOf('app_second_inst')).toEqual(['second-tool']);
  });
});
