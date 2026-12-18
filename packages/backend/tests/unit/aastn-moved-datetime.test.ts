/**
 * `mca.teros.datetime` moved to the Station app `app.teros.datetime` behind
 * the per-Workspace flag `agent-apps.moved.datetime` (AASTN-REQ-17).
 *
 * Provisioning runs on McaService over an in-memory database. The bridge is
 * the real AgentAppsBridge, registered as the Station access as the container
 * does; its Station adapter is a stand-in whose `callTool` runs the real
 * `app.teros.datetime` (packages/agent-apps-station) through its factory, and
 * its local manager stands for the MCA.
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Db } from 'mongodb';
import { FEATURE_FLAG_REGISTRY } from '@teros/shared';
import { datetimeApp } from '../../../agent-apps-station/src/apps/datetime';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaService } from '../../src/services/mca-service';
import { MOVED_MCAS } from '../../src/services/moved-mcas';
import { setStationAccess } from '../../src/services/station-access';
import { InMemoryDb } from './_in-memory-db';

type Json = Record<string, any>;

const WS = 'work_moved';
const OWNER = 'user_owner';
const AGENTS = ['agent_ada', 'agent_bob'];
const MCA = 'mca.teros.datetime';
const APP = 'app.teros.datetime';
const FLAG = 'agent-apps.moved.datetime';

/** The real app.teros.datetime, answering tool calls through its factory. */
async function stationApp() {
  const entry = await datetimeApp();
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
      deliver({ id, version: '2.0', timestamp: new Date().toISOString(), sessionId: 's_test', ...msg });
    });
  const tools = (await send({ type: 'list_tools' })).tools as Json[];
  return { send, tools };
}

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
      name: 'DateTime',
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
      name: 'DateTime',
      status: 'active',
      runtime: { transport: 'agent-apps' },
      availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' },
    },
  ]);
  return db;
}

/** Apps and grants of the workspace, without generated ids and times. */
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

describe('AASTN-REQ-17 — the flag', () => {
  it('[AASTN-AC-31] agent-apps.moved.datetime is no feature flag in 1.7.0, and the table still names the moved MCA', () => {
    expect(FEATURE_FLAG_REGISTRY[FLAG]).toBeUndefined();
    expect(MOVED_MCAS[MCA]).toEqual({ appId: APP, flag: FLAG });
  });
});

describe('AASTN-REQ-17 — provisioning moves mca.teros.datetime both ways', () => {
  let db: InMemoryDb;
  let flags: Record<string, boolean>;
  let resolved: string[];
  let service: McaService;
  let bridge: AgentAppsBridge;
  let stationCalls: Array<{ appId: string; tool: string; output: string }>;
  let localCalls: string[];
  let policies: Map<string, Json>;

  async function provisionAll() {
    for (const agentId of AGENTS) await service.ensureProvisionedApps(agentId, WS);
  }

  beforeEach(async () => {
    setStationAccess(null);
    db = seed();
    flags = {};
    resolved = [];
    stationCalls = [];
    localCalls = [];
    policies = new Map();
    const featureFlags = {
      resolve: async (key: string, ctx: { workspaceId?: string }) => {
        resolved.push(key);
        return ctx.workspaceId === WS ? (flags[key] ?? false) : false;
      },
    };
    service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });

    const app = await stationApp();
    const localManager = {
      executeTool: async (toolName: string) => {
        localCalls.push(toolName);
        return { output: 'answered by the MCA', isError: false, mcaId: MCA };
      },
      shutdown: async () => {},
    } as never;
    bridge = new AgentAppsBridge(db as unknown as Db, { stations: [], localManager, featureFlags: featureFlags as never });
    await (bridge as any).adapter.shutdown();
    (bridge as any).adapter = {
      callTool: async (appId: string, tool: string, input: Json) => {
        const res = await app.send({ type: 'tool_call', tool, arguments: input, context: {} });
        const output = typeof res.result === 'string' ? res.result : JSON.stringify(res.result ?? res.error);
        stationCalls.push({ appId, tool, output });
        return { success: res.success !== false, output };
      },
      getAgentPolicy: async (_appId: string, _ws: string, agentId: string) => policies.get(agentId) ?? null,
      putAgentPolicy: async (_appId: string, _ws: string, agentId: string, policy: Json) => {
        policies.set(agentId, { ...(policies.get(agentId) ?? {}), ...policy });
      },
      listTools: async () => [],
      shutdown: async () => {},
    };
  });

  afterEach(() => setStationAccess(null));

  /** The Station announced app.teros.datetime (what discovery or announce does). */
  async function announce() {
    const app = await stationApp();
    bridge.setStaticToolsForMca(
      APP,
      app.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object' as const, properties: t.parameters?.properties ?? {}, required: t.parameters?.required },
        ...(t.annotations ? { annotations: t.annotations } : {}),
      })),
    );
    setStationAccess(bridge);
  }

  it('[AASTN-AC-31] flag off: provisioning is what it is without a Station, and no flag is read without one', async () => {
    await provisionAll();
    const withoutStation = state(db);
    expect(resolved).toEqual([]);
    expect(withoutStation.apps.map((a) => `${a.mcaId}:${a.name}`)).toEqual([
      'mca.teros.datetime:datetime',
      'mca.teros.guide:guide',
    ]);

    db = seed();
    service = new McaService(db as unknown as Db, {
      featureFlags: { resolve: async (key: string) => (resolved.push(key), false) } as never,
    });
    await announce();
    await provisionAll();
    expect(state(db)).toEqual(withoutStation);
    expect(resolved).toContain(FLAG);
  });

  it('[AASTN-AC-31] flag on: the Station app answers get-current under the same tool name; flag off again: the MCA answers', async () => {
    // Today: the MCA, for both agents.
    await provisionAll();
    const before = state(db);
    const mcaApp = appOf(db, MCA);
    expect(before.grants).toEqual([
      'agent_ada -> mca.teros.datetime (datetime)',
      'agent_ada -> mca.teros.guide (guide)',
      'agent_bob -> mca.teros.datetime (datetime)',
      'agent_bob -> mca.teros.guide (guide)',
    ]);

    // Flag on with a Station serving the app: one agent's provisioning moves the workspace.
    await announce();
    flags[FLAG] = true;
    await service.ensureProvisionedApps('agent_ada', WS);
    const on = state(db);
    expect(on.apps).toContainEqual({ mcaId: APP, name: 'datetime', status: 'active', scope: 'shared' });
    expect(on.apps).toContainEqual({ mcaId: MCA, name: 'datetime-moved', status: 'active', scope: 'shared' });
    expect(on.grants).toEqual([
      'agent_ada -> app.teros.datetime (datetime)',
      'agent_ada -> mca.teros.guide (guide)',
      'agent_bob -> app.teros.datetime (datetime)',
      'agent_bob -> mca.teros.guide (guide)',
    ]);
    // The read-only tools are allowed in each agent's Policy, as the MCA's were.
    expect(policies.get('agent_ada')?.rules.find((r: Json) => r.tool === 'get-current')?.effect).toBe('allow');
    await service.ensureProvisionedApps('agent_bob', WS);
    expect(state(db)).toEqual(on);

    const replacement = appOf(db, APP);
    const tools = await bridge.getToolsForApp(replacement.appId);
    expect(tools.tools.map((t) => t.name)).toContain('datetime_get-current');
    const answer = await bridge.executeTool('datetime_get-current', { timezone: 'UTC' }, {
      appId: replacement.appId,
      agentId: 'agent_ada',
      userId: OWNER,
      workspaceId: WS,
    });
    expect(answer.isError).toBe(false);
    expect(JSON.parse(answer.output).timezone).toBe('UTC');
    expect(stationCalls.map((c) => [c.appId, c.tool])).toEqual([[replacement.appId, 'get-current']]);
    expect(localCalls).toEqual([]);

    // Flag off again: the MCA is back under its name, with both agents.
    flags[FLAG] = false;
    await service.ensureProvisionedApps('agent_bob', WS);
    const off = state(db);
    expect(off.grants).toEqual(before.grants);
    expect(off.apps).toContainEqual({ mcaId: MCA, name: 'datetime', status: 'active', scope: 'shared' });
    expect(off.apps).toContainEqual({ mcaId: APP, name: 'datetime-moved-2', status: 'active', scope: 'shared' });
    expect(appOf(db, MCA).appId).toBe(mcaApp.appId);
    expect(policies.get('agent_ada')?.rules ?? []).toEqual([]);

    const back = await bridge.executeTool('datetime_get-current', { timezone: 'UTC' }, {
      appId: mcaApp.appId,
      agentId: 'agent_ada',
      userId: OWNER,
      workspaceId: WS,
    });
    expect(back.output).toBe('answered by the MCA');
    expect(localCalls).toEqual(['datetime_get-current']);
    expect(stationCalls).toHaveLength(1);

    // And on once more: the same replacement app takes the name back.
    flags[FLAG] = true;
    await provisionAll();
    expect(state(db)).toEqual(on);
    expect(appOf(db, APP).appId).toBe(replacement.appId);
  });

  it('[AASTN-AC-31] flag on with no Station: the MCA stays', async () => {
    await provisionAll();
    const before = state(db);
    flags[FLAG] = true;
    await provisionAll();
    expect(state(db)).toEqual(before);
  });

  it('[AASTN-AC-31] a new workspace with the flag on gets the app under the MCA name', async () => {
    await announce();
    flags[FLAG] = true;
    await provisionAll();
    expect(state(db).apps).toEqual([
      { mcaId: APP, name: 'datetime', status: 'active', scope: 'shared' },
      { mcaId: 'mca.teros.guide', name: 'guide', status: 'active', scope: 'shared' },
    ]);
    expect(state(db).grants).toContain('agent_bob -> app.teros.datetime (datetime)');
  });

  it('[AASTN-AC-31] an agent with DateTime switched off gets neither', async () => {
    await announce();
    flags[FLAG] = true;
    await db.collection('agents').updateOne({ agentId: 'agent_bob' }, { $set: { disabledSystemApps: [MCA] } });
    await provisionAll();
    expect(state(db).grants).toEqual([
      'agent_ada -> app.teros.datetime (datetime)',
      'agent_ada -> mca.teros.guide (guide)',
      'agent_bob -> mca.teros.guide (guide)',
    ]);
  });
});
