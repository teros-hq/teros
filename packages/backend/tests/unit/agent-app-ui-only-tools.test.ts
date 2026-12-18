/**
 * AAUI-REQ-3 — a tool an app keeps for its own UI (agentapps ui.visibility): no
 * agent is offered it nor can call it, and the app's window still can.
 *
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */

import { describe, expect, it } from 'bun:test';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { catalogTools } from '../../src/services/moved-mcas';

const APP = { appId: 'app_cos', mcaId: 'app.company-os', name: 'company-os', ownerId: 'work_1' };
const TOOLS = [
  { name: 'log-idea', description: '', ui: { visibility: ['model', 'app'] } },
  { name: 'list-runs', description: '' },
  { name: 'decide_idea', description: '', ui: { visibility: ['app'] } },
  { name: 'score-run', description: '', ui: { visibility: ['model'] } },
];

/** A bridge over a fake Station; `cached` says whether Teros already knows the app's tools. */
function bridgeWith(cached: boolean) {
  const ran: string[] = [];
  const bridge = Object.create(AgentAppsBridge.prototype) as AgentAppsBridge;
  Object.assign(bridge as any, {
    staticToolsCache: new Map(),
    toolIndex: new Map(),
    pendingApprovals: new Map(),
    routesToStation: async () => true,
    appForRouting: async () => APP,
    adapter: {
      listTools: async () => TOOLS,
      warmup: async () => ({ tools: TOOLS }),
      callTool: async (_app: string, tool: string) => {
        ran.push(tool);
        return { success: true, output: 'done' };
      },
    },
    mcaService: { getApp: async () => APP, isReadOnlyMemberOfApp: async () => false },
  });
  if (cached) {
    bridge.setStaticToolsForMca(APP.mcaId, TOOLS.map((t) => ({ ...t, inputSchema: { type: 'object', properties: {} } })));
  }
  return { bridge, ran };
}

const OFFERED = ['company-os_log-idea', 'company-os_list-runs', 'company-os_score-run'];

describe('AAUI-REQ-3 — tools only the app’s own UI may call', () => {
  for (const cached of [true, false]) {
    it(`[AAUI-AC-13] are offered to no agent (tools ${cached ? 'known' : 'read from the Station'})`, async () => {
      const { bridge } = bridgeWith(cached);
      expect((await bridge.getToolsForApp(APP.appId)).tools.map((t) => t.name)).toEqual(OFFERED);
      expect((await bridge.getOrSpawn(APP.appId)).tools.map((t) => t.name)).toEqual(OFFERED);
      expect((await bridge.registerApp(APP.appId))?.tools.map((t) => t.name)).toEqual(OFFERED);
      expect(bridge.getStaticToolsForMca(APP.mcaId).map((t) => t.name)).toEqual(['log-idea', 'list-runs', 'score-run']);
    });
  }

  it('[AAUI-AC-13] run for the app’s window and for nobody else', async () => {
    const { bridge, ran } = bridgeWith(true);
    const agent = await bridge.executeTool('company-os_decide-idea', {}, { appId: APP.appId, agentId: 'agent_a' });
    expect(agent.isError).toBe(true);
    expect(agent.output).toContain('not found');
    // Its own name in the app does not get around it.
    expect((await bridge.executeTool('decide_idea', {}, { appId: APP.appId, agentId: 'agent_a' })).isError).toBe(true);
    expect(ran).toEqual([]);

    const ui = await bridge.executeTool('company-os_decide-idea', {}, { appId: APP.appId, userId: 'user_1', origin: { kind: 'ui' } });
    expect(ui.isError).toBe(false);
    expect(ran).toEqual(['decide_idea']);
  });

  it('[AAUI-AC-13] are not in the catalog', () => {
    expect(catalogTools(APP.mcaId, TOOLS).map((t) => t.name)).toEqual(['log-idea', 'list-runs', 'score-run']);
  });

  for (const cached of [true, false]) {
    it(`[AAUI-AC-14] the app's own UI lists them, with their visibility (tools ${cached ? 'known' : 'read from the Station'})`, async () => {
      const { bridge } = bridgeWith(cached);
      const listed = (await bridge.getToolsForApp(APP.appId, { forUi: true })).tools;
      expect(listed.map((t) => [t.name, t.visibility])).toEqual([
        ['company-os_log-idea', ['model', 'app']],
        ['company-os_list-runs', undefined],
        ['company-os_decide-idea', ['app']],
        ['company-os_score-run', ['model']],
      ]);
      expect((await bridge.getToolsForApp(APP.appId)).tools.map((t) => t.name)).toEqual(OFFERED);
      expect((await bridge.getToolsForApp(APP.appId)).tools.some((t) => 'visibility' in t)).toBe(false);
    });
  }

  it('[AAUI-AC-14] a tool kept for the model is refused to the app’s UI', async () => {
    const { bridge, ran } = bridgeWith(true);
    const ui = await bridge.executeTool('company-os_score-run', {}, { appId: APP.appId, userId: 'user_1', origin: { kind: 'ui' } });
    expect(ui.isError).toBe(true);
    expect(ui.output).toContain("cannot be called from the app's UI");
    expect(ran).toEqual([]);

    const agent = await bridge.executeTool('company-os_score-run', {}, { appId: APP.appId, agentId: 'agent_a' });
    expect(agent.isError).toBe(false);
    expect(ran).toEqual(['score-run']);
  });
});
