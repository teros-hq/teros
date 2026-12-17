/**
 * The machine family of the move table (AASTN-REQ-18, batch B4): bash and
 * terminal (one capability), filesystem, file-processor, browser and ui, all
 * in `relay` mode.
 *
 *   bridge.executeTool → (Station stand-in) the real relay app of each MCA
 *   from packages/agent-apps-station → HTTP POST /api/agent-apps/mca-relay
 *   (the real route) → bridge.runMcaRelay → local MCA manager (a stand-in for
 *   the MCA's container).
 *
 * Plus the kernel's checks by these MCA ids: they answer the same with the
 * move on (the Terminal's machine app, the capability toggles, the agent a
 * parked MCA's container reports over its WebSocket).
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import { MCA_MOVES, mcaMoveOf, reportedMcaId } from '@teros/shared';
import { mcaApp } from '../../../agent-apps-station/src/apps/mca-app';
import { MACHINE_MOVES } from '../../../shared/src/mca/moved/machine';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { followCapability } from '../../src/services/agent-capabilities';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaConnectionManager } from '../../src/services/mca-connection-manager';
import { McaService } from '../../src/services/mca-service';
import { grantsOfMcaApp } from '../../src/services/moved-mca-grants';
import { movedMcaTable } from '../../src/services/moved-mcas';
import { setStationAccess } from '../../src/services/station-access';
import { CrewIdentities } from '../../src/services/terminal/crew-identity';
import { InMemoryDb } from './_in-memory-db';

type Json = Record<string, any>;

const WS = 'work_machine';
const OWNER = 'user_owner';
const AGENTS = ['agent_ada', 'agent_bob'];
const TOKEN = 'station-token';
const LIST = 'agent-apps.moved';
const MCAS_DIR = join(import.meta.dir, '../../../../mcas');
const MACHINE = [
  'mca.teros.bash',
  'mca.teros.terminal',
  'mca.teros.filesystem',
  'mca.teros.file-processor',
  'mca.teros.browser',
  'mca.teros.ui',
];
const appIdOf = (mcaId: string) => mcaId.replace(/^mca\./, 'app.');
const nameOf = (mcaId: string) => mcaId.split('.').pop()!;
const toolsOf = (mcaId: string) =>
  JSON.parse(readFileSync(join(MCAS_DIR, mcaId, 'tools.json'), 'utf8')).tools as Json[];
const manifestOf = (mcaId: string) => JSON.parse(readFileSync(join(MCAS_DIR, mcaId, 'manifest.json'), 'utf8'));

function seed(): InMemoryDb {
  const db = new InMemoryDb();
  db.seed('workspaces', [{ workspaceId: WS, ownerId: OWNER, status: 'active' }]);
  db.seed('users', [{ userId: OWNER, role: 'user' }]);
  db.seed(
    'agents',
    AGENTS.map((agentId) => ({
      agentId,
      ownerId: OWNER,
      workspaceId: WS,
      status: 'active',
      // The power capabilities are off by default: these agents have them on.
      enabledSystemApps: [...MACHINE],
    })),
  );
  db.seed('mca_catalog', [
    ...MACHINE.map((mcaId) => ({
      mcaId,
      name: manifestOf(mcaId).name,
      status: 'active',
      availability: { ...manifestOf(mcaId).availability },
    })),
    ...MACHINE.map((mcaId) => ({
      mcaId: appIdOf(mcaId),
      name: manifestOf(mcaId).name,
      status: 'active',
      runtime: { transport: 'agent-apps' },
      availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' },
    })),
  ]);
  return db;
}

function state(db: InMemoryDb) {
  const apps = db.collection('apps').docs;
  const byId = new Map(apps.map((a) => [a.appId, a]));
  return {
    apps: apps
      .map((a) => `${a.mcaId}:${a.name}`)
      .sort(),
    grants: db
      .collection('agent_app_access')
      .docs.map((g) => `${g.agentId} -> ${byId.get(g.appId)?.mcaId} (${byId.get(g.appId)?.name})`)
      .sort(),
  };
}

const appOf = (db: InMemoryDb, mcaId: string) => db.collection('apps').docs.find((a) => a.mcaId === mcaId)!;

describe('AASTN-REQ-18 — the machine family of the table', () => {
  it('[AASTN-AC-32] bash, terminal, filesystem, file-processor, browser and ui are relay lines', () => {
    expect(MACHINE_MOVES.map((m) => m.mcaId)).toEqual(MACHINE);
    for (const mcaId of MACHINE) {
      expect(mcaMoveOf(mcaId)).toEqual({ mcaId, appId: appIdOf(mcaId), mode: 'relay' });
      expect(MCA_MOVES).toContainEqual(mcaMoveOf(mcaId)!);
      expect(movedMcaTable()[mcaId]).toEqual({ appId: appIdOf(mcaId) });
      expect(reportedMcaId(appIdOf(mcaId))).toBe(mcaId);
    }
  });

  it('[AASTN-AC-32] each relay app lists its MCA tools.json as is', async () => {
    for (const move of MACHINE_MOVES) {
      const entry = await mcaApp(move, { backend: { url: 'http://127.0.0.1:9', token: 't' } });
      const listed = (await spawn(entry)({ type: 'list_tools' })).tools as Json[];
      const declared = toolsOf(move.mcaId).filter((t) => !t.name.startsWith('_'));
      expect(listed.map((t) => [t.name, t.description, t.parameters, t.annotations])).toEqual(
        declared.map((t) => [t.name, t.description, t.inputSchema, t.annotations]),
      );
    }
  });
});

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
      deliver({ id, version: '2.0', timestamp: new Date().toISOString(), sessionId: 's', ...msg });
    });
}

describe('AASTN-REQ-18 — the machine MCAs moved by the flag list', () => {
  let db: InMemoryDb;
  let flags: Record<string, unknown>;
  let service: McaService;
  let bridge: AgentAppsBridge;
  let server: Server;
  let backendUrl: string;
  let localCalls: Array<{ toolName: string; input: Json; context: Json }>;
  let answer: (toolName: string, input: Json, context: Json) => Promise<Json>;
  let featureFlags: { resolve: (key: string, ctx: { workspaceId?: string }) => Promise<unknown> };
  const relayApps = new Map<string, (msg: Json) => Promise<Json>>();

  const localManager = {
    registerApp: async (appId: string) => {
      const app = db.collection('apps').docs.find((a) => a.appId === appId);
      if (!app) return null;
      const mapping = new Map(toolsOf(app.mcaId).map((t) => [`${app.name}_${t.name.replace(/_/g, '-')}`, t.name]));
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
    localCalls = [];
    answer = async () => ({ output: 'answered by the MCA', isError: false, mcaId: 'x' });
    featureFlags = {
      resolve: async (key: string, ctx: { workspaceId?: string }) =>
        ctx.workspaceId === WS ? (flags[key] ?? false) : false,
    };
    service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });

    bridge = new AgentAppsBridge(db as unknown as Db, {
      stations: [],
      localManager: localManager as never,
      featureFlags: featureFlags as never,
    });
    await (bridge as any).adapter.shutdown();
    // The real relay app of each MCA, answering through its factory as the Station does.
    relayApps.clear();
    for (const move of MACHINE_MOVES) {
      const entry = await mcaApp(move, { backend: { url: backendUrl, token: TOKEN } });
      const send = spawn(entry);
      relayApps.set(move.appId, send);
      const listed = (await send({ type: 'list_tools' })).tools as Json[];
      bridge.setStaticToolsForMca(
        move.appId,
        listed.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { type: 'object' as const, properties: t.parameters?.properties ?? {}, required: t.parameters?.required },
          ...(t.annotations ? { annotations: t.annotations } : {}),
        })),
      );
    }
    (bridge as any).adapter = {
      callTool: async (appId: string, tool: string, input: Json, ctx: Json) => {
        const catalogId = db.collection('apps').docs.find((a) => a.appId === appId)?.mcaId ?? appId;
        const send = relayApps.get(catalogId)!;
        const res = await send({
          type: 'tool_call',
          tool,
          arguments: input,
          context: { userId: ctx.userId, installationId: ctx.installationId, agentId: ctx.agentId, requestId: ctx.requestId },
        });
        return res.success === false
          ? { success: false, output: `[${res.error.code}] ${res.error.message}` }
          : { success: true, output: res.result };
      },
      getAgentPolicy: async () => null,
      putAgentPolicy: async () => {},
      listTools: async () => [],
      shutdown: async () => {},
    };
  });

  afterEach(() => setStationAccess(null));

  async function moveOn(list: string[] = MACHINE) {
    setStationAccess(bridge);
    flags[LIST] = list;
    await provisionAll();
  }

  it('[AASTN-AC-34] an empty list gives the provisioning of today, with the Station there and the machine lines in the table', async () => {
    await provisionAll();
    const withoutStation = state(db);
    expect(withoutStation.apps).toEqual(MACHINE.map((m) => `${m}:${nameOf(m)}`).sort());
    db = seed();
    service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });
    setStationAccess(bridge);
    await provisionAll();
    expect(state(db)).toEqual(withoutStation);
  });

  it('[AASTN-AC-34] listed, each replacement takes the MCA app name and grants; the MCA apps stay, parked with none', async () => {
    await provisionAll();
    await moveOn();
    const { apps, grants } = state(db);
    for (const mcaId of MACHINE) {
      expect(apps).toContain(`${appIdOf(mcaId)}:${nameOf(mcaId)}`);
      expect(apps).toContain(`${mcaId}:${nameOf(mcaId)}-moved`);
      for (const agentId of AGENTS) expect(grants).toContain(`${agentId} -> ${appIdOf(mcaId)} (${nameOf(mcaId)})`);
    }
    expect(grants.filter((g) => g.includes('-> mca.'))).toEqual([]);

    // Off again: the MCAs are back under their names, with their agents.
    flags[LIST] = [];
    await provisionAll();
    for (const mcaId of MACHINE) expect(appOf(db, mcaId).name).toBe(nameOf(mcaId));
    expect(state(db).grants.filter((g) => g.includes('-> app.'))).toEqual([]);
  });

  it('[AASTN-AC-34] bash and terminal are one capability: listing one moves both', async () => {
    for (const listed of ['mca.teros.bash', 'mca.teros.terminal']) {
      db = seed();
      service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });
      await moveOn([listed]);
      const { grants } = state(db);
      expect(grants).toContain('agent_ada -> app.teros.bash (bash)');
      expect(grants).toContain('agent_ada -> app.teros.terminal (terminal)');
      expect(grants).toContain('agent_ada -> mca.teros.filesystem (filesystem)');
    }
  });

  it('[AASTN-AC-33] a relayed call of each machine MCA answers what the local manager answers, run in the parked MCA app', async () => {
    await moveOn();
    for (const mcaId of MACHINE) {
      localCalls = [];
      const tool = toolsOf(mcaId).find((t) => !t.name.startsWith('_') && !t.name.startsWith('-'))!.name;
      answer = async () => ({
        output: `${tool} output of ${mcaId}`,
        isError: false,
        mcaId,
        attachments: [{ url: 'https://x/y.png', mime: 'image/png', filename: 'y.png' }],
      });
      const replacement = appOf(db, appIdOf(mcaId));
      const parked = appOf(db, mcaId);
      const relayed = await bridge.executeTool(`${nameOf(mcaId)}_${tool}`, { command: 'echo hi' }, {
        appId: replacement.appId,
        agentId: 'agent_ada',
        userId: OWNER,
        workspaceId: WS,
        channelId: 'ch_1',
      });
      expect(localCalls).toHaveLength(1);
      const [local] = localCalls;
      expect(local.toolName).toBe(`${nameOf(mcaId)}-moved_${tool.replace(/_/g, '-')}`);
      expect(local.context).toMatchObject({ appId: parked.appId, userId: OWNER, agentId: 'agent_ada', channelId: 'ch_1', workspaceId: WS });
      expect(relayed).toEqual((await localManager.executeTool(local.toolName, local.input, local.context)) as never);
      expect(bridge.getMcaIdForTool(`${nameOf(mcaId)}_${tool}`)).toBe(mcaId);

      answer = async () => ({ output: `Error: ${tool} failed`, isError: true, mcaId });
      localCalls = [];
      const failed = await bridge.executeTool(`${nameOf(mcaId)}_${tool}`, {}, {
        appId: replacement.appId,
        agentId: 'agent_ada',
        userId: OWNER,
        workspaceId: WS,
      });
      expect(failed).toEqual({ output: `Error: ${tool} failed`, isError: true, mcaId });
    }
  });

  it('[AASTN-AC-34] the kernel finds the machine apps it uses by MCA id: the parked Bash, Browser and Terminal apps', async () => {
    await moveOn();
    // The Terminal domain's machine app and the Claude Code runner's terminal
    // host look for the Workspace's mca.teros.bash app; the Browser window for
    // its mca.teros.browser app. Each is the parked MCA app, a container.
    for (const mcaId of ['mca.teros.bash', 'mca.teros.browser', 'mca.teros.terminal']) {
      const found = (await service.listWorkspaceApps(WS)).filter((a) => a.mcaId === mcaId);
      expect(found.map((a) => [a.name, a.status, a.scope])).toEqual([[`${nameOf(mcaId)}-moved`, 'active', 'shared']]);
    }
  });

  it('[AASTN-AC-34] granting or revoking a replacement toggles its MCA capability, as the MCA app does', async () => {
    await moveOn();
    const agents = db.collection('agents');
    expect(await followCapability(db as unknown as Db, 'agent_ada', 'app.teros.bash', false)).toBe(true);
    const ada = agents.docs.find((a) => a.agentId === 'agent_ada')!;
    expect(ada.enabledSystemApps).not.toContain('mca.teros.bash');
    expect(ada.enabledSystemApps).not.toContain('mca.teros.terminal');
    expect(await followCapability(db as unknown as Db, 'agent_ada', 'app.teros.terminal', true)).toBe(true);
    expect(agents.docs.find((a) => a.agentId === 'agent_ada')!.enabledSystemApps).toContain('mca.teros.terminal');
  });

  it('[AASTN-AC-34] the agent a parked MCA reports over its WebSocket is checked against the replacement grants', async () => {
    await provisionAll();
    const bashApp = appOf(db, 'mca.teros.bash');
    const terminalApp = appOf(db, 'mca.teros.terminal');
    const manager = new McaConnectionManager(db as unknown as Db);
    const resolve = (app: Json, hint?: string) =>
      (manager as any).resolveEffectiveAgentId({ appId: app.appId, mcaId: app.mcaId, ownerId: app.ownerId }, hint);
    const crew = (app: Json, hint: string) =>
      new CrewIdentities(db as unknown as Db).agent({ sessionId: `mca:${app.appId}`, userId: OWNER } as never, hint);
    const before = [await resolve(terminalApp, 'agent_bob'), await resolve(terminalApp), (await crew(bashApp, 'agent_bob')).id];
    expect(before).toEqual(['agent_bob', undefined, 'agent_bob']);

    await moveOn();
    expect(await grantsOfMcaApp(db as unknown as Db, { appId: terminalApp.appId })).toEqual(
      AGENTS.map((agentId) => ({ agentId })),
    );
    const after = [await resolve(terminalApp, 'agent_bob'), await resolve(terminalApp), (await crew(bashApp, 'agent_bob')).id];
    expect(after).toEqual(before);
    // A forged agent is still refused.
    expect(await resolve(terminalApp, 'agent_eve')).toBeUndefined();
  });
});
