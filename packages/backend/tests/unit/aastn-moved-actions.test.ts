/**
 * The kernel-action MCAs moved by the flag list (AASTN-REQ-18, family
 * `actions`): mca.teros.todo-list, mca.teros.memory and mca.teros.workflows
 * in `relay` mode, end to end:
 *
 *   bridge.executeTool → (Station stand-in) the real `relay` app from
 *   packages/agent-apps-station → HTTP POST /api/agent-apps/mca-relay (the
 *   real route) → bridge.runMcaRelay → local MCA manager (a stand-in for the
 *   MCA container).
 *
 * And the id audit of the family: where the kernel checks one of these ids,
 * the replacement behaves as the MCA.
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import { type McaMove, mcaMoveOf, reportedMcaId, type WsHandlerContext } from '@teros/shared';
import { mcaApp } from '../../../agent-apps-station/src/apps/mca-app';
import { createExecuteToolHandler } from '../../src/handlers/domains/app/execute-tool';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaMemoryHooks } from '../../src/services/mca-memory-hooks';
import { McaService } from '../../src/services/mca-service';
import { McaToolExecutor } from '../../src/services/mca-tool-executor';
import { setStationAccess } from '../../src/services/station-access';
import { setTodoChangeNotifier, type TodoChangeNotifier } from '../../src/services/todo-change-notifier';
import { InMemoryDb } from './_in-memory-db';

type Json = Record<string, any>;

const WS = 'work_actions';
const OWNER = 'user_owner';
const AGENTS = ['agent_ada', 'agent_bob'];
const TOKEN = 'station-token';
const LIST = 'agent-apps.moved';

/** Each MCA of the family, with one read and one write tool of its own. */
const FAMILY = [
  { mcaId: 'mca.teros.todo-list', name: 'todo-list', read: 'get-tree', write: 'add-node', args: { text: 'Buy milk' } },
  { mcaId: 'mca.teros.memory', name: 'memory', read: 'memory-search-knowledge', write: 'memory-save-knowledge', args: { content: 'x' } },
  { mcaId: 'mca.teros.workflows', name: 'workflows', read: 'list-flows', write: 'create-flow', args: { name: 'f' } },
] as const;

const toolsOf = (mcaId: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, '../../../../mcas', mcaId, 'tools.json'), 'utf8')).tools as Json[];

describe('AASTN-REQ-18 — the actions family in the table', () => {
  it('[AASTN-AC-32] todo-list, memory and workflows are relay lines; their replacement reports the MCA id', () => {
    for (const { mcaId } of FAMILY) {
      const appId = mcaId.replace(/^mca\./, 'app.');
      expect(mcaMoveOf(mcaId)).toEqual({ mcaId, appId, mode: 'relay' });
      expect(reportedMcaId(appId)).toBe(mcaId);
      expect(reportedMcaId(mcaId)).toBe(mcaId);
    }
  });
});

for (const mca of FAMILY) {
  const MCA = mca.mcaId;
  const APP = MCA.replace(/^mca\./, 'app.');
  const MOVE = mcaMoveOf(MCA) as McaMove;
  const TOOLS = toolsOf(MCA);

  describe(`AASTN-REQ-18 — ${MCA} moved by the flag list (relay)`, () => {
    let db: InMemoryDb;
    let flags: Record<string, unknown>;
    let service: McaService;
    let bridge: AgentAppsBridge;
    let server: Server;
    let backendUrl: string;
    let listed: Json[];
    let localCalls: Array<{ toolName: string; input: Json; context: Json }>;
    let stationCalls: string[];
    let answer: (toolName: string, input: Json) => Promise<Json>;
    let featureFlags: { resolve: (key: string, ctx: { workspaceId?: string }) => Promise<unknown> };

    function seed(): InMemoryDb {
      const d = new InMemoryDb();
      d.seed('workspaces', [{ workspaceId: WS, ownerId: OWNER, status: 'active' }]);
      d.seed('users', [{ userId: OWNER, role: 'user' }]);
      d.seed('agents', AGENTS.map((agentId) => ({ agentId, ownerId: OWNER, workspaceId: WS, status: 'active' })));
      d.seed('mca_catalog', [
        { mcaId: MCA, name: mca.name, status: 'active', availability: { enabled: true, system: true, hidden: true, role: 'user' } },
        {
          mcaId: APP,
          name: mca.name,
          status: 'active',
          runtime: { transport: 'agent-apps' },
          availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' },
        },
      ]);
      return d;
    }

    const appsOf = (mcaId: string) => db.collection('apps').docs.filter((a) => a.mcaId === mcaId);
    const grants = () => {
      const byId = new Map(db.collection('apps').docs.map((a) => [a.appId, a]));
      return db
        .collection('agent_app_access')
        .docs.map((g) => `${g.agentId} -> ${byId.get(g.appId)?.mcaId} (${byId.get(g.appId)?.name})`)
        .sort();
    };
    const snapshot = () => ({
      apps: db.collection('apps').docs.map((a) => `${a.mcaId}:${a.name}:${a.status}`).sort(),
      grants: grants(),
    });

    const localManager = {
      registerApp: async (appId: string) => {
        const app = db.collection('apps').docs.find((a) => a.appId === appId);
        if (!app) return null;
        const mapping = new Map(TOOLS.map((t) => [`${app.name}_${t.name}`, t.name]));
        return { appId, mcaId: app.mcaId, appName: app.name, toolNameMapping: mapping, tools: [], status: 'standby' };
      },
      executeTool: async (toolName: string, input: Json, context: Json) => {
        localCalls.push({ toolName, input, context });
        return answer(toolName, input);
      },
      shutdown: async () => {},
    };

    async function provisionAll() {
      for (const agentId of AGENTS) await service.ensureProvisionedApps(agentId, WS);
    }

    async function moveOn() {
      setStationAccess(bridge);
      flags[LIST] = [MCA];
      await provisionAll();
      return { replacement: appsOf(APP)[0], parked: appsOf(MCA)[0] };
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
      stationCalls = [];
      answer = async (toolName) => ({ output: `{"ran":"${toolName}"}`, isError: false, mcaId: MCA });
      featureFlags = {
        resolve: async (key: string, ctx: { workspaceId?: string }) => (ctx.workspaceId === WS ? (flags[key] ?? false) : false),
      };
      service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });

      // The real relay app of the MCA, answering through its factory as the Station does.
      const entry = await mcaApp(MOVE, { backend: { url: backendUrl, token: TOKEN } });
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
      listed = (await send({ type: 'list_tools' })).tools as Json[];

      bridge = new AgentAppsBridge(db as unknown as Db, {
        stations: [],
        localManager: localManager as never,
        featureFlags: featureFlags as never,
      });
      await (bridge as any).adapter.shutdown();
      (bridge as any).adapter = {
        callTool: async (_appId: string, tool: string, input: Json, ctx: Json) => {
          stationCalls.push(tool);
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

    afterEach(() => {
      setStationAccess(null);
      setTodoChangeNotifier(null);
    });

    it('[AASTN-AC-32] the app lists the MCA tools.json: names, descriptions, schemas and annotations', () => {
      expect(listed.map((t) => t.name)).toEqual(TOOLS.filter((t) => !t.name.startsWith('_')).map((t) => t.name));
      for (const t of listed) {
        const m = TOOLS.find((x) => x.name === t.name)!;
        expect([t.description, t.parameters, t.annotations]).toEqual([m.description, m.inputSchema, m.annotations]);
      }
    });

    it('[AASTN-AC-31] an empty list gives the provisioning of today, with the Station there', async () => {
      await provisionAll();
      const withoutStation = snapshot();
      expect(withoutStation.apps).toEqual([`${MCA}:${mca.name}:active`]);
      db = seed();
      service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });
      setStationAccess(bridge);
      await provisionAll();
      expect(snapshot()).toEqual(withoutStation);
    });

    it('[AASTN-AC-34] listed, the replacement takes the MCA name and grants; off again, the MCA is back', async () => {
      await provisionAll();
      const before = snapshot();
      const { replacement, parked } = await moveOn();
      expect([replacement.name, parked.name, parked.status]).toEqual([mca.name, `${mca.name}-moved`, 'active']);
      expect(grants()).toEqual(AGENTS.map((a) => `${a} -> ${APP} (${mca.name})`));
      flags[LIST] = [];
      await provisionAll();
      expect(snapshot().grants).toEqual(before.grants);
      expect(appsOf(MCA)[0].name).toBe(mca.name);
    });

    it('[AASTN-AC-33] a relayed read and write answer what the local manager answers, run in the parked MCA app', async () => {
      const { replacement, parked } = await moveOn();
      for (const [tool, input] of [
        [mca.read, {}],
        [mca.write, mca.args],
      ] as const) {
        localCalls = [];
        const relayed = await bridge.executeTool(`${mca.name}_${tool}`, input as Json, {
          appId: replacement.appId,
          agentId: 'agent_ada',
          userId: OWNER,
          workspaceId: WS,
          channelId: 'ch_1',
        });
        expect(localCalls).toHaveLength(1);
        const [local] = localCalls;
        expect(local.toolName).toBe(`${mca.name}-moved_${tool}`);
        expect(local.input).toEqual(input);
        expect(local.context).toMatchObject({ appId: parked.appId, userId: OWNER, agentId: 'agent_ada', workspaceId: WS });
        expect(relayed).toEqual((await localManager.executeTool(local.toolName, local.input, local.context)) as never);
      }
      // The kernel's checks by tool (todo notifier, Tasks autoplay, workflows filter) see the MCA id.
      expect(bridge.getMcaIdForTool(`${mca.name}_${mca.write}`)).toBe(MCA);

      answer = async () => ({ output: 'Error: nope', isError: true, mcaId: MCA });
      const failed = await bridge.executeTool(`${mca.name}_${mca.write}`, mca.args as Json, {
        appId: replacement.appId,
        agentId: 'agent_ada',
        userId: OWNER,
        workspaceId: WS,
      });
      expect(failed).toEqual({ output: 'Error: nope', isError: true, mcaId: MCA });
    });

    it('[AASTN-AC-33] the replacement cannot be uninstalled, as the MCA cannot', async () => {
      const { replacement, parked } = await moveOn();
      const asMca = await service.deleteApp(parked.appId, OWNER);
      const asReplacement = await service.deleteApp(replacement.appId, OWNER);
      expect(asMca.success).toBe(false);
      expect(asReplacement).toEqual(asMca);
      expect(appsOf(APP)).toHaveLength(1);
    });

    it('[AASTN-AC-33] the windows find the parked MCA app by its id and run it locally, as today', async () => {
      const { replacement, parked } = await moveOn();
      const listedApps = db.collection('apps').docs.filter((a) => a.ownerId === WS);
      expect(listedApps.find((a) => a.mcaId === MCA)?.appId).toBe(parked.appId);
      expect(listedApps.find((a) => a.mcaId === MCA)?.appId).not.toBe(replacement.appId);
    });

    it('[AASTN-AC-33] a call the kernel makes itself runs in the MCA app through the local manager, as today; an agent call goes to the Station', async () => {
      const { replacement, parked } = await moveOn();
      const ctx = { appId: replacement.appId, agentId: 'agent_ada', userId: OWNER, workspaceId: WS, channelId: 'ch_1' };
      const kernel = await bridge.executeTool(`${mca.name}_${mca.read}`, {}, { ...ctx, kernelCall: true });
      expect(stationCalls).toEqual([]);
      expect(localCalls).toHaveLength(1);
      expect(localCalls[0].toolName).toBe(`${mca.name}-moved_${mca.read}`);
      expect(localCalls[0].context).toMatchObject({ appId: parked.appId, agentId: 'agent_ada', workspaceId: WS });
      expect(kernel).toEqual({ output: `{"ran":"${mca.name}-moved_${mca.read}"}`, isError: false, mcaId: MCA });

      // By tool name alone (a context prehook, a flow): the same.
      await bridge.executeTool(`${mca.name}_${mca.read}`, {}, { agentId: 'agent_ada', userId: OWNER, workspaceId: WS, kernelCall: true });
      expect(stationCalls).toEqual([]);
      expect(localCalls).toHaveLength(2);

      await bridge.executeTool(`${mca.name}_${mca.read}`, {}, ctx);
      expect(stationCalls).toEqual([mca.read]);
      expect(localCalls).toHaveLength(3);
    });

    if (MCA === 'mca.teros.memory') {
      it('[AASTN-AC-33] the memory hooks run in the MCA app, never through the Station (no Station rule can stop them)', async () => {
        const { replacement } = await moveOn();
        const exec = new McaToolExecutor(bridge as never, service, 'agent_ada', 'ch_1', { userId: OWNER, workspaceId: WS });
        (exec as any).initialized = true;
        (exec as any).toolToAppId = new Map(
          ['memory-get-context-for-query', 'memory-save-conversation'].map((t) => [`memory_${t}`, replacement.appId]),
        );
        answer = async (toolName) =>
          toolName.endsWith('get-context-for-query')
            ? { output: '{"success":true,"context":"remembered"}', isError: false, mcaId: MCA }
            : { output: '{"success":true}', isError: false, mcaId: MCA };
        const hooks = new McaMemoryHooks(exec, 'agent_ada');
        expect(await hooks.beforeResponse('what did I say?')).toBe('remembered');
        await hooks.afterResponse('hi', 'hello');
        expect(stationCalls).toEqual([]);
        expect(localCalls.map((c) => c.toolName)).toEqual([
          'memory-moved_memory-get-context-for-query',
          'memory-moved_memory-save-conversation',
        ]);
      });
    }

    if (MCA === 'mca.teros.todo-list') {
      it('[AASTN-AC-33] a todo write from a window announces the change for the MCA app and for its replacement', async () => {
        const { replacement, parked } = await moveOn();
        const emitted: Json[] = [];
        setTodoChangeNotifier({ emit: async (c: Json) => void emitted.push(c) } as unknown as TodoChangeNotifier);
        const executeTool = mock(async () => ({ output: '{"node":{"nodeId":"n1","parentId":null}}', isError: false, mcaId: MCA }));
        const handler = createExecuteToolHandler(service, { executeTool } as never, { canAccess: async () => true } as never);
        for (const appId of [parked.appId, replacement.appId]) {
          await handler({ userId: OWNER } as WsHandlerContext, { appId, tool: 'add-node', input: { text: 'x' } });
        }
        expect(emitted.map((c) => [c.workspaceId, c.action, c.nodeId])).toEqual([
          [WS, 'add-node', 'n1'],
          [WS, 'add-node', 'n1'],
        ]);
      });
    }
  });
}
