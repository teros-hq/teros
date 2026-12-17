/**
 * MCAs served as Agent Apps by the Station from one table and one flag list,
 * `agent-apps.moved` (AASTN-REQ-18), and the `relay` mode end to end:
 *
 *   bridge.executeTool → (Station stand-in) the real `relay` app of
 *   mca.teros.todo-list from packages/agent-apps-station → HTTP
 *   POST /api/agent-apps/mca-relay (the real route) → bridge.runMcaRelay →
 *   local MCA manager (a stand-in for the todo-list container).
 *
 * todo-list is a relay line of the table (family `actions`). The real Station's handing of the
 * requestId to the app is tested in agent-apps-station (mca-app.test.ts).
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import { FEATURE_FLAG_REGISTRY, type McaMove, mcaMoveOf, reportedMcaId } from '@teros/shared';
import { mcaApp } from '../../../agent-apps-station/src/apps/mca-app';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaService } from '../../src/services/mca-service';
import { MOVED_MCAS, movedMcaTable } from '../../src/services/moved-mcas';
import { setStationAccess } from '../../src/services/station-access';
import { InMemoryDb } from './_in-memory-db';

type Json = Record<string, any>;

const WS = 'work_relay';
const OWNER = 'user_owner';
const AGENTS = ['agent_ada', 'agent_bob'];
const MCA = 'mca.teros.todo-list';
const APP = 'app.teros.todo-list';
const TODO = mcaMoveOf(MCA) as McaMove;
const TOKEN = 'station-token';
const LIST = 'agent-apps.moved';
const TOOLS = JSON.parse(
  readFileSync(join(import.meta.dir, '../../../../mcas/mca.teros.todo-list/tools.json'), 'utf8'),
).tools as Json[];

function seed(): InMemoryDb {
  const db = new InMemoryDb();
  db.seed('workspaces', [{ workspaceId: WS, ownerId: OWNER, status: 'active' }]);
  db.seed('users', [{ userId: OWNER, role: 'user' }]);
  db.seed(
    'agents',
    AGENTS.map((agentId) => ({ agentId, ownerId: OWNER, workspaceId: WS, status: 'active' })),
  );
  db.seed('mca_catalog', [
    {
      mcaId: MCA,
      name: 'To Do',
      status: 'active',
      availability: { enabled: true, system: true, hidden: true, role: 'user' },
    },
    {
      mcaId: 'mca.teros.guide',
      name: 'Guide',
      status: 'active',
      availability: { enabled: true, system: true, hidden: true, role: 'user' },
    },
    {
      mcaId: APP,
      name: 'To Do',
      status: 'active',
      runtime: { transport: 'agent-apps' },
      availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' },
    },
  ]);
  return db;
}

function state(db: InMemoryDb) {
  const apps = db.collection('apps').docs;
  const byId = new Map(apps.map((a) => [a.appId, a]));
  return {
    apps: apps
      .map((a) => ({ mcaId: a.mcaId, name: a.name, status: a.status, scope: a.scope }))
      .sort((a, b) => `${a.mcaId}${a.name}`.localeCompare(`${b.mcaId}${b.name}`)),
    grants: db
      .collection('agent_app_access')
      .docs.map((g) => `${g.agentId} -> ${byId.get(g.appId)?.mcaId} (${byId.get(g.appId)?.name})`)
      .sort(),
  };
}

const appOf = (db: InMemoryDb, mcaId: string) => db.collection('apps').docs.find((a) => a.mcaId === mcaId)!;

describe('AASTN-REQ-18 — the flag and the table', () => {
  it('[AASTN-AC-31] agent-apps.moved is no feature flag in 1.7.0, and datetime keeps its own key in the table', () => {
    expect(FEATURE_FLAG_REGISTRY[LIST]).toBeUndefined();
    expect(FEATURE_FLAG_REGISTRY['agent-apps.moved.datetime']).toBeUndefined();
    expect(MOVED_MCAS['mca.teros.datetime']).toEqual({
      appId: 'app.teros.datetime',
      flag: 'agent-apps.moved.datetime',
    });
  });
});

describe('AASTN-REQ-18 — a relay MCA moved by the flag list', () => {
  let db: InMemoryDb;
  let flags: Record<string, unknown>;
  let service: McaService;
  let bridge: AgentAppsBridge;
  let server: Server;
  let backendUrl: string;
  let policies: Map<string, Json>;
  let relayBodies: Json[];
  /** How the Station stand-in behaves: relays and answers, or gives up once the MCA runs. */
  let stationGivesUp: boolean;
  let localCalls: Array<{ toolName: string; input: Json; context: Json }>;
  let answer: (toolName: string, input: Json, context: Json) => Promise<Json>;
  let featureFlags: { resolve: (key: string, ctx: { workspaceId?: string }) => Promise<unknown> };

  const localManager = {
    registerApp: async (appId: string) => {
      const app = db.collection('apps').docs.find((a) => a.appId === appId);
      if (!app) return null;
      const mapping = new Map(TOOLS.map((t) => [`${app.name}_${t.name.replace(/_/g, '-')}`, t.name]));
      return { appId, mcaId: app.mcaId, appName: app.name, toolNameMapping: mapping, tools: [], status: 'standby' };
    },
    executeTool: async (toolName: string, input: Json, context: Json) => {
      localCalls.push({ toolName, input, context });
      return answer(toolName, input, context);
    },
    shutdown: async () => {},
  };

  async function provisionAll() {
    for (const agentId of AGENTS) await service.ensureProvisionedApps(agentId, WS);
  }

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const routes = createAgentAppsRoutes({ db: db as unknown as Db, bridge, announceToken: TOKEN });
      if (!(await routes(req, res, req.url ?? ''))) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    backendUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
  });

  beforeEach(async () => {
    setStationAccess(null);
    db = seed();
    flags = { [LIST]: [] };
    policies = new Map();
    relayBodies = [];
    stationGivesUp = false;
    localCalls = [];
    answer = async () => ({ output: 'answered by the MCA', isError: false, mcaId: MCA });
    featureFlags = {
      resolve: async (key: string, ctx: { workspaceId?: string }) =>
        ctx.workspaceId === WS ? (flags[key] ?? false) : false,
    };
    service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });

    // The real relay app of todo-list, answering through its factory as the Station does.
    const fetchImpl = (async (url: string, init: RequestInit) => {
      relayBodies.push(JSON.parse(String(init.body)));
      return fetch(url, init);
    }) as unknown as typeof fetch;
    const entry = await mcaApp(TODO, { backend: { url: backendUrl, token: TOKEN }, fetchImpl });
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
    const send = (msg: Json): Promise<Json> =>
      new Promise((resolve) => {
        const id = `m_${++n}`;
        waiting.set(id, resolve);
        deliver({ id, version: '2.0', timestamp: new Date().toISOString(), sessionId: 's', ...msg });
      });
    const listed = (await send({ type: 'list_tools' })).tools as Json[];

    bridge = new AgentAppsBridge(db as unknown as Db, {
      stations: [],
      localManager: localManager as never,
      featureFlags: featureFlags as never,
    });
    await (bridge as any).adapter.shutdown();
    (bridge as any).adapter = {
      // The Station forwards the call's context to the app as it came (mca-app.test.ts proves it).
      callTool: async (_appId: string, tool: string, input: Json, ctx: Json) => {
        const reply = send({
          type: 'tool_call',
          tool,
          arguments: input,
          context: { userId: ctx.userId, installationId: ctx.installationId, agentId: ctx.agentId, requestId: ctx.requestId },
        });
        if (stationGivesUp) {
          while (localCalls.length === 0) await new Promise((r) => setTimeout(r, 5));
          throw new Error('Request timed out after 60000ms');
        }
        const res = await reply;
        return res.success === false
          ? { success: false, output: `[${res.error.code}] ${res.error.message}` }
          : { success: true, output: res.result };
      },
      getAgentPolicy: async (_a: string, _w: string, agentId: string) => policies.get(agentId) ?? null,
      putAgentPolicy: async (_a: string, _w: string, agentId: string, policy: Json) => {
        policies.set(agentId, { ...(policies.get(agentId) ?? {}), ...policy });
      },
      listTools: async () => [],
      shutdown: async () => {},
    };
    bridge.setStaticToolsForMca(
      APP,
      listed.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object' as const, properties: t.parameters?.properties ?? {}, required: t.parameters?.required },
        ...(t.annotations ? { annotations: t.annotations } : {}),
      })),
    );
  });

  afterEach(() => setStationAccess(null));

  /** Turn the move on: the Station serves the app and the Workspace lists todo-list. */
  async function moveOn() {
    setStationAccess(bridge);
    flags[LIST] = [MCA];
    await provisionAll();
    return { replacement: appOf(db, APP), parked: appOf(db, MCA) };
  }

  const call = (tool: string, input: Json, appId: string, extra: Json = {}) =>
    bridge.executeTool(`todo-list_${tool}`, input, {
      appId,
      agentId: 'agent_ada',
      userId: OWNER,
      workspaceId: WS,
      channelId: 'ch_1',
      ...extra,
    });

  it('[AASTN-AC-31] an empty list gives the provisioning of today, with the Station there and a relay line in the table', async () => {
    expect(movedMcaTable()[MCA]).toEqual({ appId: APP });
    await provisionAll();
    const withoutStation = state(db);
    expect(withoutStation.apps.map((a) => `${a.mcaId}:${a.name}`)).toEqual([
      'mca.teros.guide:guide',
      'mca.teros.todo-list:todo-list',
    ]);
    db = seed();
    service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });
    setStationAccess(bridge);
    await provisionAll();
    expect(state(db)).toEqual(withoutStation);
  });

  it('[AASTN-AC-34] listed, the replacement takes the name, the grants and the permissions set on the MCA app', async () => {
    await provisionAll();
    const mcaApp0 = appOf(db, MCA);
    const custom = { ...mcaApp0.permissions, tools: { ...mcaApp0.permissions.tools, 'delete-node': 'forbid', 'get-tree': 'ask' } };
    await db.collection('apps').updateOne({ appId: mcaApp0.appId }, { $set: { permissions: custom } });

    const { replacement, parked } = await moveOn();
    expect(parked.appId).toBe(mcaApp0.appId);
    expect(parked.name).toBe('todo-list-moved');
    expect(replacement.name).toBe('todo-list');
    expect(replacement.permissions).toEqual(custom);
    expect(state(db).grants).toEqual([
      'agent_ada -> app.teros.todo-list (todo-list)',
      'agent_ada -> mca.teros.guide (guide)',
      'agent_bob -> app.teros.todo-list (todo-list)',
      'agent_bob -> mca.teros.guide (guide)',
    ]);
    const rules = policies.get('agent_ada')?.rules as Json[];
    expect(rules.find((r) => r.tool === 'delete-node')?.effect).toBe('deny');
    expect(rules.find((r) => r.tool === 'get-tree')?.effect).toBe('ask');

    // Off again: the MCA app is back under its name, unchanged.
    flags[LIST] = [];
    await provisionAll();
    expect(appOf(db, MCA).name).toBe('todo-list');
    expect(appOf(db, MCA).permissions).toEqual(custom);
  });

  it('[AASTN-AC-33] a relayed call answers the same text, error flag and attachments as the local manager', async () => {
    // A new Workspace with the list on: the replacement under the MCA name, and
    // the MCA app parked with no grants, where its calls run.
    const { replacement, parked } = await moveOn();
    expect([replacement.name, parked.name]).toEqual(['todo-list', 'todo-list-moved']);
    expect(state(db).grants.filter((g) => g.includes(MCA))).toEqual([]);
    answer = async () => ({
      output: '{"node":{"nodeId":"n1"}}',
      isError: false,
      mcaId: MCA,
      attachments: [{ url: 'https://x/y.png', mime: 'image/png', filename: 'y.png' }],
    });
    const controller = new AbortController();
    const relayed = await call('add-node', { text: 'Buy milk' }, replacement.appId, { signal: controller.signal });

    expect(localCalls).toHaveLength(1);
    const [local] = localCalls;
    expect(local.toolName).toBe('todo-list-moved_add-node');
    expect(local.input).toEqual({ text: 'Buy milk' });
    expect(local.context).toMatchObject({
      appId: parked.appId,
      userId: OWNER,
      agentId: 'agent_ada',
      channelId: 'ch_1',
      workspaceId: WS,
    });
    expect(local.context.signal).toBe(controller.signal);
    const direct = await localManager.executeTool(local.toolName, local.input, local.context);
    expect(relayed).toEqual(direct as never);
    expect(relayed.mcaId).toBe(MCA);
    expect(bridge.getMcaIdForTool('todo-list_add-node')).toBe(MCA);
    expect(reportedMcaId(APP)).toBe(MCA);

    answer = async () => ({ output: 'Error: Parent node not found', isError: true, mcaId: MCA });
    const failed = await call('add-node', { text: 'x', parentId: 'nope' }, replacement.appId);
    expect(failed).toEqual({ output: 'Error: Parent node not found', isError: true, mcaId: MCA });

    const big = 'x'.repeat(120_000);
    answer = async () => ({ output: big, isError: false, mcaId: MCA });
    expect((await call('get-tree', {}, replacement.appId)).output).toBe(big);
  });

  it('[AASTN-AC-33] a relay id is taken once; a used, forged or unauthenticated relay runs nothing', async () => {
    const { replacement } = await moveOn();
    await call('get-tree', {}, replacement.appId);
    expect(localCalls).toHaveLength(1);
    const [used] = relayBodies;
    expect(used.relayId.startsWith('relay_')).toBe(true);
    expect(Object.keys(used).sort()).toEqual(['arguments', 'relayId', 'tool']);

    const post = (body: Json, token = TOKEN) =>
      fetch(`${backendUrl}/api/agent-apps/mca-relay`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post(used)).status).toBe(404);
    expect((await post({ ...used, relayId: 'relay_forged' })).status).toBe(404);
    expect((await post(used, 'wrong')).status).toBe(401);
    expect(localCalls).toHaveLength(1);
  });

  it('[AASTN-AC-33] the Station giving up does not cut the MCA short: its answer comes back under its own limits', async () => {
    const { replacement } = await moveOn();
    stationGivesUp = true;
    answer = async () => {
      await new Promise((r) => setTimeout(r, 50));
      return { output: 'long run done', isError: false, mcaId: MCA };
    };
    const res = await call('get-tree', {}, replacement.appId);
    expect(res).toEqual({ output: 'long run done', isError: false, mcaId: MCA });
  });

  it('[AASTN-AC-33] cancelling the call aborts the relayed call in the MCA', async () => {
    const { replacement } = await moveOn();
    answer = (_t, _i, context) =>
      new Promise((resolve) => {
        context.signal.addEventListener('abort', () =>
          resolve({ output: 'Error: The operation was aborted', isError: true, mcaId: MCA }),
        );
      });
    const controller = new AbortController();
    const pending = call('get-tree', {}, replacement.appId, { signal: controller.signal });
    while (localCalls.length === 0) await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    expect(await pending).toEqual({ output: 'Error: The operation was aborted', isError: true, mcaId: MCA });
  });

  it('[AASTN-AC-31] listed but not served by a Station, the MCA stays', async () => {
    await provisionAll();
    const before = state(db);
    flags[LIST] = [MCA];
    await provisionAll();
    expect(state(db)).toEqual(before);
  });
});
