/**
 * The Teros Station end to end (AASTN-REQ-5..7, AASTN-REQ-10).
 *
 * Starts the real Teros Station process (packages/agent-apps-station
 * `src/main.ts`, serving app.hello) over a throwaway MongoDB database, and
 * wires a real AgentAppsBridge, McaService, PermissionManager and
 * McaToolExecutor to it. The agent's calls are
 * what the LLM loop would send; no LLM is needed. The card's decisions are
 * what the client sends: `respondToToolPermission` (PermissionManager
 * `handleResponse`, whose restored executor calls the bridge exactly as
 * MessageHandler.executeRestoredTool does) and, for the "always" pills,
 * `app.updateToolPermission` (McaService `updateToolPermission`).
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { createPermissionManager } from '../../src/handlers/message/permission-manager';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { agentPrincipalId, terosHostKey } from '../../src/services/agent-apps/host-key';
import { FeatureFlagService } from '../../src/services/feature-flag-service';
import type { McaManager } from '../../src/services/mca-manager';
import { McaService } from '../../src/services/mca-service';
import { McaToolExecutor } from '../../src/services/mca-tool-executor';
import { setStationAccess } from '../../src/services/station-access';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const REPO_ROOT = join(import.meta.dir, '../../../..');
const STATION_MAIN = join(REPO_ROOT, 'packages/agent-apps-station/src/main.ts');
const ENCRYPTION_SECRET = join(REPO_ROOT, '.secrets/system/encryption.json');

const TOKEN = `teros-test-${randomBytes(8).toString('hex')}`;
const WS = 'work_aastn_e2e';
const APP_ID = 'app_hello_e2e';
const TOOL = 'hello_greet';
const USER = 'user_pablo';

let client: MongoClient;
let db: Db;
let dbName: string;
let station: ChildProcess;
let stationUrl: string;
let stationLog = '';
let tmp: string;
let wroteSecret = false;
let bridge: AgentAppsBridge;
let mcaService: McaService;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

/** Start `packages/agent-apps-station/src/main.ts` and wait until it listens. */
async function startStation(port: number): Promise<void> {
  station = spawn(process.execPath, [STATION_MAIN], {
    env: {
      PATH: process.env.PATH ?? '',
      AGENT_APPS_STATION_ID: 'stn_teros_e2e',
      AGENT_APPS_STATION_PUBLIC_URL: 'https://station.example.com',
      AGENT_APPS_STATION_HOST: '127.0.0.1',
      AGENT_APPS_STATION_PORT: String(port),
      AGENT_APPS_STATION_TOKEN: TOKEN,
      AGENT_APPS_STATION_HOME_WORKSPACE_ID: 'work_station_home',
      // Required to start; no app of this suite reads Teros's agents through it.
      AGENT_APPS_TEROS_BACKEND_URL: 'http://127.0.0.1:9',
      AGENT_APPS_OBJECT_STORAGE_PATH: join(tmp, 'objects'),
      MONGODB_URI,
      MONGODB_DATABASE: dbName,
      AGENT_APPS_STATION_FIXTURE_APPS: '@agentapps/app.hello',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  station.stdout?.on('data', (d) => (stationLog += d.toString()));
  station.stderr?.on('data', (d) => (stationLog += d.toString()));
  const deadline = Date.now() + 30_000;
  while (!stationLog.includes('listening on')) {
    if (station.exitCode !== null) throw new Error(`Teros Station exited:\n${stationLog}`);
    if (Date.now() > deadline) throw new Error(`Teros Station did not start:\n${stationLog}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The agent's Policy as the Station holds it. */
async function policyOf(agentId: string): Promise<{ rules: Array<Record<string, unknown>> } | null> {
  const res = await fetch(`${stationUrl}/api/policies/${encodeURIComponent(agentPrincipalId(agentId))}`, {
    headers: { authorization: `Bearer ${terosHostKey(TOKEN, WS)}` },
  });
  return res.status === 200 ? ((await res.json()) as { rules: Array<Record<string, unknown>> }) : null;
}

/** One conversation of an agent: its executor, wired to a real PermissionManager. */
function conversation(agentId: string) {
  const channelId = `ch_${agentId}`;
  const asks: string[] = [];
  const wakes: Array<Array<{ toolName: string; outcome: string }>> = [];
  const restoredResults: Array<{ output: string; isError: boolean }> = [];

  const permissions = createPermissionManager({
    broadcastToChannel: () => {},
    onBatchResolved: async ({ outcomes }) => {
      wakes.push(outcomes.map((o) => ({ toolName: o.toolName, outcome: o.outcome })));
    },
  });
  const ask = permissions.createAskPermissionCallback(channelId, USER, (toolCallId) => ({
    messageId: `msg_${toolCallId}`,
    toolCallId: toolCallId ?? 'tc_unknown',
    toolName: TOOL,
  }));

  const executor = new McaToolExecutor(bridge as unknown as McaManager, mcaService, agentId, channelId, {
    workspaceId: WS,
    userId: USER,
    onAskPermission: async (...args) => {
      const resolution = await ask(...args);
      if (typeof resolution === 'object') asks.push(resolution.requestId);
      return resolution;
    },
  });
  (executor as any).initialized = true;
  (executor as any).toolToAppId = new Map([[TOOL, APP_ID]]);
  (executor as any).cachedTools = [
    { name: TOOL, description: 'Greet', input_schema: { type: 'object', properties: {} } },
  ];
  executor.setUserContext(USER, WS);

  /** What the client's respondToToolPermission does, with MessageHandler's restored executor. */
  async function respond(requestId: string, granted: boolean) {
    const result = await permissions.handleResponse(requestId, granted, async (p) => {
      restoredResults.push(
        await bridge.executeTool(p.toolName, p.input, {
          agentId,
          channelId: p.channelId,
          appId: p.appId,
          userId: USER,
          workspaceId: p.workspaceId ?? WS,
          toolCallId: p.toolCallId,
          hostApproved: true,
        }),
      );
    });
    // MessageHandler.handlePermissionResponse: a deny reaches the Station.
    if (result && !granted && result.toolCallId) await bridge.denyStationApproval(result.toolCallId);
    // The resolution runs detached (fire-and-forget), as in production.
    const deadline = Date.now() + 10_000;
    while (permissions.hasPendingInChannel(channelId) || wakes.length === 0) {
      if (Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  return { executor, asks, wakes, restoredResults, respond, permissions };
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'aastn-e2e-'));
  // The Station reads the Teros system key from .secrets, as the backend does.
  if (!existsSync(ENCRYPTION_SECRET)) {
    mkdirSync(join(REPO_ROOT, '.secrets/system'), { recursive: true });
    writeFileSync(ENCRYPTION_SECRET, JSON.stringify({ masterKey: randomBytes(32).toString('hex') }));
    wroteSecret = true;
  }

  client = new MongoClient(MONGODB_URI);
  await client.connect();
  dbName = `teros_test_aastn_e2e_${Date.now()}_${randomBytes(3).toString('hex')}`;
  db = client.db(dbName);
  const now = new Date().toISOString();
  await db.collection('workspaces').insertOne({ workspaceId: WS, name: 'E2E' });
  await db.collection('apps').insertOne({
    appId: APP_ID,
    mcaId: 'app.hello',
    ownerId: WS,
    ownerType: 'workspace',
    installedBy: USER,
    name: 'hello',
    scope: 'shared',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  });
  for (const agentId of ['agent_a', 'agent_b', 'agent_c']) {
    await db.collection('agents').insertOne({ agentId, workspaceId: WS, ownerId: USER, status: 'active' });
  }

  const port = await freePort();
  stationUrl = `http://127.0.0.1:${port}`;
  await startStation(port);

  const featureFlags = new FeatureFlagService(db);
  bridge = new AgentAppsBridge(db, {
    stations: [{ id: 'teros', url: stationUrl, token: TOKEN }],
    featureFlags,
  });
  setStationAccess(bridge);
  mcaService = new McaService(db);

  // What server-bootstrap does at boot: learn the apps the Station serves.
  const discovered = await bridge.discoverApps();
  for (const app of discovered.discovered) {
    bridge.setStaticToolsForMca(
      app.appId,
      app.tools.map((t: any) => ({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object' as const, properties: t.parameters?.properties ?? {} },
      })),
    );
  }
}, 60_000);

afterAll(async () => {
  setStationAccess(null);
  await bridge?.shutdown();
  station?.kill('SIGTERM');
  await db?.dropDatabase();
  await client?.close();
  if (wroteSecret) rmSync(ENCRYPTION_SECRET, { force: true });
  rmSync(tmp, { recursive: true, force: true });
});

describe('AASTN — an agent uses app.hello on the Teros Station end to end', () => {
  it('[AASTN-AC-14] the Teros Station serves app.hello and Teros learns its tools', () => {
    expect(bridge.servesApp('app.hello')).toBe(true);
    expect(bridge.getStaticToolsForMca('app.hello').map((t) => t.name)).toContain('greet');
  });

  it('giving an agent access creates its Policy before its first call with the installation permissions (a tool without annotations asks); agent_app_access holds no permission', async () => {
    expect(await policyOf('agent_a')).toBeNull();
    await mcaService.grantAccess({
      agentId: 'agent_a',
      appId: APP_ID,
      grantedBy: USER,
      permissions: { tools: { greet: 'allow' }, defaultPermission: 'allow' },
    });
    const policy = await policyOf('agent_a');
    expect(policy).toMatchObject({
      principalId: 'teros/agent_a',
      defaultEffect: 'ask',
      rules: [
        { installation: APP_ID, tool: 'greet', effect: 'ask' },
        { installation: APP_ID, tool: 'countdown', effect: 'ask' },
      ],
      approver: 'host',
    });
    const access = await db.collection('agent_app_access').findOne({ agentId: 'agent_a', appId: APP_ID });
    expect(access).not.toBeNull();
    expect(access).not.toHaveProperty('permissions');
  });

  it('[AASTN-AC-9] [AASTN-AC-14] a tool whose Rule says ask shows the permission card; Allow runs it once; the next call asks again', async () => {
    const chat = conversation('agent_a');

    const first = await chat.executor.executeTool(TOOL, { name: 'Pablo' }, { toolCallId: 'tc_1' });
    // The card: the turn ends on the permission marker, nothing ran.
    expect(first.endsTurn).toBe(true);
    expect(first.awaiting).toBe('permission');
    expect(first.output).toContain('permission_requested');
    expect(chat.asks).toHaveLength(1);
    expect(chat.permissions.hasPendingInChannel('ch_agent_a')).toBe(true);

    await chat.respond(chat.asks[0], true);
    expect(chat.restoredResults).toHaveLength(1);
    expect(chat.restoredResults[0].isError).toBe(false);
    expect(chat.restoredResults[0].output).toContain('Hello, Pablo!');
    // PERMB: one wake for the batch, naming the granted call.
    expect(chat.wakes).toEqual([[{ toolName: TOOL, outcome: 'granted' }]]);

    const second = await chat.executor.executeTool(TOOL, { name: 'Pablo' }, { toolCallId: 'tc_2' });
    expect(second.awaiting).toBe('permission');
    expect(chat.asks).toHaveLength(2);
    await chat.respond(chat.asks[1], false);
  });

  it('[AASTN-AC-7] each agent opens its own Session as its own Principal: one agent allowed, another asked', async () => {
    await mcaService.grantAccess({ agentId: 'agent_b', appId: APP_ID, grantedBy: USER });
    // Agent B's own Policy allows the tool; agent A's still asks.
    await fetch(`${stationUrl}/api/policies/${encodeURIComponent(agentPrincipalId('agent_b'))}`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${terosHostKey(TOKEN, WS)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ rules: [{ id: 'b1', installation: APP_ID, tool: 'greet', effect: 'allow' }] }),
    });
    const b = conversation('agent_b');
    const ran = await b.executor.executeTool(TOOL, { name: 'Bea' }, { toolCallId: 'tc_b1' });
    expect(ran.output).toContain('Hello, Bea!');
    expect(b.asks).toHaveLength(0);

    const a = conversation('agent_a');
    const asked = await a.executor.executeTool(TOOL, { name: 'Bea' }, { toolCallId: 'tc_a9' });
    expect(asked.awaiting).toBe('permission');
    await a.respond(a.asks[0], false);
  });

  it('Deny is sent to the Station: the call does not run and its Approval cannot be used', async () => {
    const chat = conversation('agent_a');
    await chat.executor.executeTool(TOOL, { name: 'Dora' }, { toolCallId: 'tc_d1' });
    const approvalId = (bridge as any).pendingApprovals.get('tc_d1').approvalId as string;
    await chat.respond(chat.asks[0], false);
    expect(chat.restoredResults).toHaveLength(0);
    expect(chat.wakes).toEqual([[{ toolName: TOOL, outcome: 'denied' }]]);
    const again = await fetch(`${stationUrl}/approvals/${approvalId}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${terosHostKey(TOKEN, WS)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(again.status).toBe(404);
  });

  it('an Approval that expired before the person answered is shown as expired and the call is not run', async () => {
    const chat = conversation('agent_a');
    await chat.executor.executeTool(TOOL, { name: 'Eva' }, { toolCallId: 'tc_e1' });
    (bridge as any).pendingApprovals.get('tc_e1').expiresAt = new Date(Date.now() - 1000).toISOString();
    await chat.respond(chat.asks[0], true);
    expect(chat.restoredResults).toHaveLength(1);
    expect(chat.restoredResults[0].isError).toBe(true);
    expect(chat.restoredResults[0].output).toContain('Approval expired');
    expect(chat.restoredResults[0].output).not.toContain('Hello, Eva!');
  });

  it('[AASTN-AC-10] Always allow runs the call and writes an allow Rule; the next call runs without a card', async () => {
    const chat = conversation('agent_a');
    await chat.executor.executeTool(TOOL, { name: 'Ana' }, { toolCallId: 'tc_3' });
    expect(chat.asks).toHaveLength(1);

    // The card's Always allow: the grant, then app.updateToolPermission.
    await chat.respond(chat.asks[0], true);
    await mcaService.updateToolPermission(APP_ID, TOOL, 'allow');
    expect(chat.restoredResults[0].output).toContain('Hello, Ana!');

    const policy = await policyOf('agent_a');
    expect(policy?.rules).toContainEqual({
      id: `teros:${APP_ID}:greet`,
      installation: APP_ID,
      tool: 'greet',
      effect: 'allow',
    });
    // The installation's permissions (what the panel shows) say the same; agent_app_access holds none.
    expect((await db.collection('apps').findOne({ appId: APP_ID }))?.permissions?.tools?.greet).toBe('allow');
    expect(await db.collection('agent_app_access').findOne({ appId: APP_ID, permissions: { $exists: true } })).toBeNull();

    const next = await chat.executor.executeTool(TOOL, { name: 'Ana' }, { toolCallId: 'tc_4' });
    expect(next.isError).toBe(false);
    expect(next.output).toContain('Hello, Ana!');
    expect(chat.asks).toHaveLength(1);
  });

  it('Always deny writes a deny Rule: the call is refused by the Station with no card', async () => {
    await mcaService.updateToolPermission(APP_ID, TOOL, 'forbid');
    expect((await policyOf('agent_a'))?.rules).toContainEqual(
      expect.objectContaining({ installation: APP_ID, tool: 'greet', effect: 'deny' }),
    );
    const chat = conversation('agent_a');
    const refused = await chat.executor.executeTool(TOOL, { name: 'Ana' }, { toolCallId: 'tc_5' });
    expect(refused.output).toContain('PERMISSION_DENIED');
    expect(chat.asks).toHaveLength(0);
  });

  it("removing an agent's access removes its Rules on the installation; deleting the agent deletes its Policy", async () => {
    await mcaService.revokeAccess('agent_a', APP_ID);
    const policy = await policyOf('agent_a');
    expect(policy?.rules.filter((r) => r.installation === APP_ID)).toEqual([]);

    const { DeletionService } = await import('../../src/services/deletion-service');
    expect(await policyOf('agent_b')).not.toBeNull();
    await new DeletionService(db).deleteAgent('agent_b', USER);
    expect(await policyOf('agent_b')).toBeNull();
  });
});
