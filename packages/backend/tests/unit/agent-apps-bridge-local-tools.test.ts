import { describe, expect, it } from 'bun:test';
import type { WsHandlerContext } from '@teros/shared';
import { createGetToolDetailsHandler } from '../../src/handlers/domains/app/get-tool-details';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';

const OWNER = 'user_owner';

const WEBFETCH = {
  name: 'webfetch',
  description: 'Fetch a web page.',
  inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'Page to fetch.' } }, required: ['url'] },
  annotations: { readOnlyHint: true, openWorldHint: true },
};

const ORG_CHART = {
  name: 'get-org-chart',
  description: 'The company org chart.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
};

const APPS: Record<string, { mcaId: string; ownerId: string }> = {
  app_webfetch: { mcaId: 'mca.teros.webfetch', ownerId: OWNER },
  app_cos: { mcaId: 'app.company-os', ownerId: OWNER },
};

function bridgeWith(localTools: Record<string, unknown[]>) {
  const bridge = Object.create(AgentAppsBridge.prototype) as AgentAppsBridge;
  Object.assign(bridge as any, {
    staticToolsCache: new Map(),
    toolIndex: new Map(),
    localManager: { getStaticToolsForMca: (mcaId: string) => localTools[mcaId] ?? [] },
  });
  bridge.setStaticToolsForMca('app.company-os', [ORG_CHART] as any);
  return bridge;
}

function details(bridge: AgentAppsBridge, appId: string, toolNames: string[]) {
  const mcaService = {
    getApp: async (id: string) => (APPS[id] ? { appId: id, scope: 'shared', ...APPS[id] } : null),
    getMcaFromCatalog: async () => null,
    isAppVisibleTo: () => true,
  } as any;
  const handler = createGetToolDetailsHandler(mcaService, bridge as any);
  return handler({ userId: OWNER, connectionId: 'c', sessionId: 's' } as WsHandlerContext, { appId, toolNames });
}

describe('AgentAppsBridge.getStaticToolsForMca with container MCAs', () => {
  it('returns the local MCA tools for an app no Station serves', () => {
    const bridge = bridgeWith({ 'mca.teros.webfetch': [WEBFETCH] });
    expect(bridge.getStaticToolsForMca('mca.teros.webfetch').map((t) => t.name)).toEqual(['webfetch']);
  });

  it('keeps the Station tools for an app the Station serves', () => {
    const bridge = bridgeWith({ 'app.company-os': [WEBFETCH] });
    expect(bridge.getStaticToolsForMca('app.company-os').map((t) => t.name)).toEqual(['get-org-chart']);
  });

  it('returns nothing for an unknown app without a local manager', () => {
    const bridge = bridgeWith({});
    (bridge as any).localManager = undefined;
    expect(bridge.getStaticToolsForMca('mca.unknown')).toEqual([]);
  });

  it('app.get-tool-details returns a container MCA tool with its description, parameters and annotations', async () => {
    const bridge = bridgeWith({ 'mca.teros.webfetch': [WEBFETCH] });
    const result = (await details(bridge, 'app_webfetch', ['webfetch'])) as any;
    expect(result.tools).toHaveLength(1);
    expect(result.tools[0].description).toBe('Fetch a web page.');
    expect(result.tools[0].annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    expect(JSON.stringify(result.tools[0])).toContain('Page to fetch.');
  });

  it('app.get-tool-details still returns a Station app tool', async () => {
    const bridge = bridgeWith({ 'mca.teros.webfetch': [WEBFETCH] });
    const result = (await details(bridge, 'app_cos', ['get-org-chart'])) as any;
    expect(result.tools.map((t: { name?: string; tool?: string }) => t.name ?? t.tool)).toEqual(['get-org-chart']);
  });
});
