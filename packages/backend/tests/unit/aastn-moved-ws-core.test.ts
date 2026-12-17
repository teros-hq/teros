/**
 * The ws and core lines of the move table (AASTN-REQ-18), end to end:
 *
 *   bridge.executeTool → (Station stand-in) the real Station app
 *   (`mcaApp()` for automate, conversations, messaging and feedback;
 *   `terosCoreApp()` for mca.teros.core) → HTTP POST /api/agent-apps/mca-relay
 *   (the real route) → bridge.runMcaRelay → local MCA manager (a stand-in for
 *   the MCA's container).
 *
 * mca.teros.core joins `app.teros.core`, an app people also install for
 * itself (AASTN-REQ-12): those installations must stay exactly as they are,
 * whatever the list says.
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import { type McaMove, mcaMoveOf } from '@teros/shared';
import { mcaApp } from '../../../agent-apps-station/src/apps/mca-app';
import { terosCoreApp } from '../../../agent-apps-station/src/apps/teros-core';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaService } from '../../src/services/mca-service';
import { catalogTools, isMovedReplacement } from '../../src/services/moved-mcas';
import { setStationAccess } from '../../src/services/station-access';
import { reportToolName } from '../../src/handlers/domains/feedback';
import { InMemoryDb } from './_in-memory-db';

type Json = Record<string, any>;

const WS = 'work_b35';
const OWNER = 'user_owner';
const AGENTS = ['agent_ada', 'agent_bob'];
const TOKEN = 'station-token';
const LIST = 'agent-apps.moved';
const CORE = 'mca.teros.core';
const CORE_APP = 'app.teros.core';
const WS_MCAS = ['mca.teros.automate', 'mca.teros.conversations', 'mca.teros.messaging', 'mca.teros.feedback'];

const toolsOf = (mcaId: string) =>
  (JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas', mcaId, 'tools.json'), 'utf8')).tools as Json[]).filter(
    (t) => !t.name.startsWith('_'),
  );
const shortName = (mcaId: string) => mcaId.split('.').pop()!;

let server: Server;
let backendUrl: string;
let bridge: AgentAppsBridge;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const routes = createAgentAppsRoutes({ db: harnessDb as unknown as Db, bridge, announceToken: TOKEN });
    if (!(await routes(req, res, req.url ?? ''))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  backendUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  setStationAccess(null);
  await new Promise((r) => server.close(r));
});

afterEach(() => setStationAccess(null));

let harnessDb: InMemoryDb;

/**
 * A Workspace provisioning `move.mcaId`, a bridge whose Station stand-in runs
 * the real app `entry`, and a local manager stand-in for the MCA's container.
 */
async function harness(move: McaMove, entryOf: (backend: { url: string; token: string }, f: typeof fetch) => Promise<any> | any) {
  const mcaTools = toolsOf(move.mcaId);
  const db = new InMemoryDb();
  harnessDb = db;
  db.seed('workspaces', [{ workspaceId: WS, ownerId: OWNER, status: 'active' }]);
  db.seed('users', [{ userId: OWNER, role: 'user' }]);
  db.seed('agents', AGENTS.map((agentId) => ({ agentId, ownerId: OWNER, workspaceId: WS, status: 'active' })));
  db.seed('mca_catalog', [
    { mcaId: move.mcaId, name: move.mcaId, status: 'active', availability: { enabled: true, system: true, hidden: true, role: 'user' } },
    {
      mcaId: move.appId,
      name: move.appId,
      status: 'active',
      runtime: { transport: 'agent-apps' },
      availability: { enabled: true, system: false, hidden: isMovedReplacement(move.appId), multi: true, role: 'user' },
    },
  ]);
  const flags: Record<string, unknown> = { [LIST]: [] };
  const featureFlags = {
    resolve: async (key: string, ctx: { workspaceId?: string }) => (ctx.workspaceId === WS ? (flags[key] ?? false) : false),
  };
  const service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });
  const localCalls: Array<{ toolName: string; input: Json; context: Json }> = [];
  let answer = async (_t: string, _i: Json, _c: Json): Promise<Json> => ({ output: 'answered by the MCA', isError: false, mcaId: move.mcaId });
  const localManager = {
    registerApp: async (appId: string) => {
      const app = db.collection('apps').docs.find((a) => a.appId === appId);
      if (!app) return null;
      const mapping = new Map(mcaTools.map((t) => [`${app.name}_${t.name}`, t.name]));
      return { appId, mcaId: app.mcaId, appName: app.name, toolNameMapping: mapping, tools: [], status: 'standby' };
    },
    executeTool: async (toolName: string, input: Json, context: Json) => {
      localCalls.push({ toolName, input, context });
      return answer(toolName, input, context);
    },
    getStaticToolsForMca: (mcaId: string) => (mcaId === move.mcaId ? toolsOf(mcaId) : []),
    shutdown: async () => {},
  };

  const requestIds: Array<string | undefined> = [];
  const entry = await entryOf({ url: backendUrl, token: TOKEN }, fetch);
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

  bridge = new AgentAppsBridge(db as unknown as Db, { stations: [], localManager: localManager as never, featureFlags: featureFlags as never });
  await (bridge as any).adapter.shutdown();
  (bridge as any).adapter = {
    callTool: async (_appId: string, tool: string, input: Json, ctx: Json) => {
      requestIds.push(ctx.requestId);
      const res = await send({
        type: 'tool_call',
        tool,
        arguments: input,
        context: { userId: ctx.userId, workspaceId: ctx.workspaceId, installationId: ctx.installationId, requestId: ctx.requestId },
      });
      return res.success === false
        ? { success: false, output: `[${res.error.code}] ${res.error.message}` }
        : { success: true, output: typeof res.result === 'string' ? res.result : JSON.stringify(res.result) };
    },
    getAgentPolicy: async () => null,
    putAgentPolicy: async () => {},
    removeAgentPolicy: async () => {},
    listTools: async () => listed,
    shutdown: async () => {},
  };
  bridge.setStaticToolsForMca(
    move.appId,
    listed.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: { type: 'object' as const, properties: t.parameters?.properties ?? {}, required: t.parameters?.required },
      ...(t.annotations ? { annotations: t.annotations } : {}),
    })),
  );

  const provisionAll = async () => {
    for (const agentId of AGENTS) await service.ensureProvisionedApps(agentId, WS);
  };
  const state = () => {
    const apps = db.collection('apps').docs;
    const byId = new Map(apps.map((a) => [a.appId, a]));
    return {
      apps: apps.map((a) => `${a.mcaId}:${a.name}${a.movedFrom ? `<${a.movedFrom}` : ''}`).sort(),
      grants: db
        .collection('agent_app_access')
        .docs.map((g) => `${g.agentId} -> ${byId.get(g.appId)?.mcaId} (${byId.get(g.appId)?.name})`)
        .sort(),
    };
  };
  const call = (app: Json, tool: string, input: Json = {}) =>
    bridge.executeTool(`${app.name}_${tool}`, input, {
      appId: app.appId,
      agentId: 'agent_ada',
      userId: OWNER,
      workspaceId: WS,
      channelId: 'ch_1',
    });
  return {
    db,
    flags,
    service,
    localCalls,
    requestIds,
    listed,
    provisionAll,
    state,
    call,
    localManager,
    setAnswer: (f: typeof answer) => {
      answer = f;
    },
    apps: (mcaId: string) => db.collection('apps').docs.filter((a) => a.mcaId === mcaId),
  };
}

describe('AASTN-REQ-18 — automate, conversations, messaging and feedback in relay', () => {
  for (const mcaId of WS_MCAS) {
    const move = mcaMoveOf(mcaId)!;
    const name = shortName(mcaId);

    it.if(existsSync(join(import.meta.dir, '../../../../mcas', mcaId, 'tools.json')))(`[AASTN-AC-31][AASTN-AC-34] ${name}: an empty list is today; listed, it moves and answers as the MCA; removed, it is back`, async () => {
      const h = await harness(move, (backend, f) => mcaApp(move, { backend, fetchImpl: f }));
      expect(h.listed.map((t) => t.name)).toEqual(toolsOf(mcaId).map((t) => t.name));

      // Empty list, Station there: today's provisioning.
      await h.provisionAll();
      const today = h.state();
      expect(today.apps).toEqual([`${mcaId}:${name}`]);
      setStationAccess(bridge);
      await h.provisionAll();
      expect(h.state()).toEqual(today);

      // Listed: the replacement takes the name and the grants; the MCA is parked.
      h.flags[LIST] = [mcaId];
      await h.provisionAll();
      expect(h.state().apps).toEqual([`${move.appId}:${name}`, `${mcaId}:${name}-moved`]);
      expect(h.state().grants).toEqual(AGENTS.map((a) => `${a} -> ${move.appId} (${name})`));

      // A relayed call answers what the local manager answers for the same call.
      const replacement = h.apps(move.appId)[0];
      const parked = h.apps(mcaId)[0];
      const tool = toolsOf(mcaId)[toolsOf(mcaId).length - 1].name;
      h.setAnswer(async () => ({
        output: `{"done":"${tool}"}`,
        isError: false,
        mcaId,
        attachments: [{ url: 'https://x/y.png', mime: 'image/png' }],
      }));
      const relayed = await h.call(replacement, tool, { a: 1 });
      expect(h.localCalls).toHaveLength(1);
      const [local] = h.localCalls;
      expect(local.toolName).toBe(`${name}-moved_${tool}`);
      expect(local.input).toEqual({ a: 1 });
      expect(local.context).toMatchObject({ appId: parked.appId, userId: OWNER, agentId: 'agent_ada', channelId: 'ch_1', workspaceId: WS });
      expect(relayed).toEqual((await h.localManager.executeTool(local.toolName, local.input, local.context)) as never);
      expect(h.requestIds[0]?.startsWith('relay_')).toBe(true);

      h.setAnswer(async () => ({ output: 'Error: nope', isError: true, mcaId }));
      expect(await h.call(replacement, tool)).toEqual({ output: 'Error: nope', isError: true, mcaId });

      // Removed: the MCA is back under its name with the grants.
      h.flags[LIST] = [];
      await h.provisionAll();
      expect(h.state().grants).toEqual(AGENTS.map((a) => `${a} -> ${mcaId} (${name})`));
      expect(h.apps(mcaId)[0].name).toBe(name);
    });
  }

  it('[AASTN-AC-34] feedback: a message report still runs in the parked MCA app, found by the MCA tool name', async () => {
    const registered = new Map([['feedback_report-bug', 'report-bug']]);
    const manager = { registerApp: async () => ({ toolNameMapping: registered }) } as never;
    expect(await reportToolName(manager, { appId: 'app_f', name: 'feedback' })).toBe('feedback_report-bug');
    expect(await reportToolName(manager, { appId: 'app_f', name: 'feedback-moved' })).toBe('feedback_report-bug');
    const fresh = { registerApp: async () => ({ toolNameMapping: new Map([['feedback-moved_report-bug', 'report-bug']]) }) } as never;
    expect(await reportToolName(fresh, { appId: 'app_f', name: 'feedback-moved' })).toBe('feedback-moved_report-bug');
  });
});

describe('AASTN-REQ-18 — mca.teros.core joins app.teros.core', () => {
  const move = mcaMoveOf(CORE)!;
  const entryOf = (backend: { url: string; token: string }, f: typeof fetch) => terosCoreApp(backend, f);

  /** An app.teros.core a person installed for itself, granted to agent_ada. */
  function installStandalone(db: InMemoryDb) {
    const now = new Date().toISOString();
    db.seed('apps', [
      { appId: 'app_own_core', mcaId: CORE_APP, ownerId: WS, ownerType: 'workspace', installedBy: OWNER, scope: 'shared', name: 'teros-core', status: 'active', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: now },
    ]);
    db.seed('agent_app_access', [{ agentId: 'agent_ada', appId: 'app_own_core', grantedBy: OWNER, grantedAt: now }]);
  }

  it('[AASTN-AC-32] the catalog keeps app.teros.core visible with its own tools; the ws replacements are hidden', () => {
    expect(isMovedReplacement(CORE_APP)).toBe(false);
    expect(catalogTools(CORE_APP, [{ name: 'list-agents' }, { name: 'create-agent' }])).toEqual([{ name: 'list-agents' }]);
    for (const id of WS_MCAS) expect(isMovedReplacement(mcaMoveOf(id)!.appId)).toBe(true);
    expect(catalogTools('app.teros.automate', [{ name: 'a' }])).toEqual([{ name: 'a' }]);
  });

  it('[AASTN-AC-36] an empty list is today: the installed app.teros.core keeps its grant and its own tools alone, with no relay', async () => {
    const h = await harness(move, entryOf);
    installStandalone(h.db);
    setStationAccess(bridge);
    await h.provisionAll();
    expect(h.state()).toEqual({
      apps: [`${CORE_APP}:teros-core`, `${CORE}:core`],
      grants: ['agent_ada -> app.teros.core (teros-core)', 'agent_ada -> mca.teros.core (core)', 'agent_bob -> mca.teros.core (core)'],
    });

    const own = h.apps(CORE_APP)[0];
    const { tools } = await bridge.getToolsForApp(own.appId);
    expect(tools.map((t) => t.name)).toEqual(['teros-core_list-agents', 'teros-core_list-work']);
    expect(bridge.getMcaIdForTool('teros-core_list-agents')).toBe(CORE_APP);

    const res = await h.call(own, 'list-agents');
    expect(res.isError).toBe(false);
    expect(h.requestIds).toEqual([undefined]);
    expect(h.localCalls).toEqual([]);
    expect((await h.call(own, 'create-agent')).isError).toBe(true);
    expect(h.localCalls).toEqual([]);
  });

  it('[AASTN-AC-36] listed: a new app.teros.core made for the move takes core; the installed one is untouched; removed, core is back', async () => {
    const h = await harness(move, entryOf);
    installStandalone(h.db);
    setStationAccess(bridge);
    await h.provisionAll();
    const before = h.state();

    h.flags[LIST] = [CORE];
    await h.provisionAll();
    await h.provisionAll();
    expect(h.state()).toEqual({
      apps: [`${CORE_APP}:core<${CORE}`, `${CORE_APP}:teros-core`, `${CORE}:core-moved`],
      grants: ['agent_ada -> app.teros.core (core)', 'agent_ada -> app.teros.core (teros-core)', 'agent_bob -> app.teros.core (core)'],
    });

    // The move's installation lists exactly the MCA tools.json, as the MCA.
    const replacement = h.apps(CORE_APP).find((a) => a.movedFrom === CORE)!;
    const { tools } = await bridge.getToolsForApp(replacement.appId);
    const declared = toolsOf(CORE);
    expect(tools.map((t) => t.name)).toEqual(declared.map((t) => `core_${t.name}`));
    for (const t of tools) {
      const d = declared.find((x) => `core_${x.name}` === t.name)!;
      expect(t.description).toBe(d.description);
      expect(t.input_schema.properties).toEqual(d.inputSchema.properties ?? {});
    }
    expect(bridge.getMcaIdForTool('core_list-agents')).toBe(CORE);

    // Its calls, list-agents included, run in the parked MCA app and answer as the MCA.
    const parked = h.apps(CORE)[0];
    for (const tool of ['list-agents', 'create-agent']) {
      h.localCalls.length = 0;
      h.setAnswer(async () => ({ output: `{"tool":"${tool}"}`, isError: false, mcaId: CORE }));
      const relayed = await h.call(replacement, tool, { name: 'x' });
      expect(h.localCalls).toHaveLength(1);
      expect(h.localCalls[0].toolName).toBe(`core-moved_${tool}`);
      expect(h.localCalls[0].context.appId).toBe(parked.appId);
      expect(relayed).toEqual({ output: `{"tool":"${tool}"}`, isError: false, mcaId: CORE });
    }

    // The installed one still reads the directory, with no relay.
    const own = h.apps(CORE_APP).find((a) => !a.movedFrom)!;
    h.localCalls.length = 0;
    h.requestIds.length = 0;
    await h.call(own, 'list-agents');
    expect(h.requestIds).toEqual([undefined]);
    expect(h.localCalls).toEqual([]);

    h.flags[LIST] = [];
    await h.provisionAll();
    expect(h.state().grants).toEqual(before.grants);
    expect(h.apps(CORE)[0].name).toBe('core');
    expect(h.apps(CORE_APP).find((a) => !a.movedFrom)?.name).toBe('teros-core');
  });
});
