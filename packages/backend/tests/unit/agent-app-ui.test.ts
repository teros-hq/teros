/**
 * Agent App UI in Teros (AAUI): the UI an app's Station serves, the Launcher's
 * windows and tool calls from a UI.
 *
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */

import { afterAll, beforeAll, describe, expect, it, mock } from 'bun:test';
import { createServer, type Server } from 'node:http';
import type { WsHandlerContext } from '@teros/shared';
import { AgentAppsManager } from '../../src/services/agent-apps';
import { createGetUiHandler } from '../../src/handlers/domains/app/get-ui';
import {
  createListUiWindowsHandler,
  launcherWindows,
} from '../../src/handlers/domains/app/list-ui-windows';
import { createExecuteToolHandler } from '../../src/handlers/domains/app/execute-tool';
import { TEROS_HOST_CAPABILITIES } from '../../src/services/agent-apps-bridge';

const UI = {
  kit: '^1.0.0',
  bridge: [1],
  integrity: 'sha384-list',
  artifacts: { web: { path: 'ui/web', entry: 'index.js' } },
  windows: [
    { name: 'hq', title: 'Company HQ', description: 'The HQ', icon: 'buildings', launcher: true },
    { name: 'run', title: 'Run', launcher: false },
  ],
};

let station: Server;
let stationUrl = '';
const seen: string[] = [];

beforeAll(async () => {
  station = createServer((req, res) => {
    seen.push(req.url ?? '');
    const send = (status: number, body: string) => {
      res.writeHead(status, { 'content-type': 'text/plain' });
      res.end(body);
    };
    if (req.url === '/apps/app.company-os/manifest') return send(200, JSON.stringify({ id: 'app.company-os', ui: UI }));
    if (req.url === '/apps/app.plain/manifest') return send(200, JSON.stringify({ id: 'app.plain' }));
    if (req.url === '/apps/app.company-os/ui/integrity.json') return send(200, '{"files":{}}');
    if (req.url === '/apps/app.company-os/ui/web/index.js') return send(200, 'globalThis.x=1');
    return send(404, 'not found');
  });
  await new Promise<void>((r) => station.listen(0, '127.0.0.1', () => r()));
  const addr = station.address();
  stationUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => station.close());

function manager() {
  return new AgentAppsManager({
    stations: [{ id: 'st', url: stationUrl }],
    host: { name: 'teros', version: 'test' },
    capabilities: { ...TEROS_HOST_CAPABILITIES },
    health: { pingIntervalMs: 3_600_000 },
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  } as any);
}

describe('AAUI-REQ-1 — the UI of an app, from its Station', () => {
  it('[AAUI-AC-1] answers the manifest ui section and both files as the Station serves them', async () => {
    const m = manager();
    const bundle = await m.fetchUi('app_1', 'app.company-os', 'work_1');
    expect(bundle?.ui).toEqual(UI);
    expect(bundle?.files).toEqual({ 'integrity.json': '{"files":{}}', 'web/index.js': 'globalThis.x=1' });
    expect(seen).toContain('/apps/app.company-os/ui/web/index.js');
    await m.shutdown();
  });

  it('[AAUI-AC-1] answers null for an app without ui', async () => {
    const m = manager();
    expect(await m.fetchUi('app_2', 'app.plain', 'work_1')).toBeNull();
    expect(await m.fetchUiManifest('app_2', 'app.plain', 'work_1')).toBeNull();
    await m.shutdown();
  });

  const app = { appId: 'app_1', mcaId: 'app.company-os', name: 'company-os', ownerId: 'work_1', scope: 'shared' };
  const mcaService = {
    getApp: async (id: string) => (id === 'app_1' ? app : null),
    isAppVisibleTo: () => true,
  } as any;
  const ctx = { userId: 'user_1' } as WsHandlerContext;

  it('[AAUI-AC-1] app.get-ui answers the bundle, { ui: null } without one, ACCESS_DENIED without access', async () => {
    const bridge = {
      getAppUi: mock(async () => ({ ui: UI, files: { 'integrity.json': '{}' } })),
      getAppUiManifest: async () => UI,
    };
    const handler = createGetUiHandler(mcaService, bridge as any, { canAccess: async () => true } as any);
    const answer = await handler(ctx, { appId: 'app_1' });
    expect(answer).toMatchObject({ appId: 'app_1', mcaId: 'app.company-os', ui: UI });
    expect(bridge.getAppUi).toHaveBeenCalledWith('app_1', 'user_1');

    const local = createGetUiHandler(mcaService, { executeTool: async () => ({}) } as any, {
      canAccess: async () => true,
    } as any);
    expect(await local(ctx, { appId: 'app_1' })).toMatchObject({ ui: null, files: {} });

    const denied = createGetUiHandler(mcaService, bridge as any, { canAccess: async () => false } as any);
    await expect(denied(ctx, { appId: 'app_1' })).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
  });
});

describe('AAUI-REQ-2 — the windows of the Launcher', () => {
  it('[AAUI-AC-2] lists only the launcher windows of a manifest', () => {
    expect(launcherWindows({ appId: 'app_1', name: 'company-os' }, UI)).toEqual([
      {
        appId: 'app_1',
        appName: 'company-os',
        window: 'hq',
        title: 'Company HQ',
        description: 'The HQ',
        icon: 'buildings',
      },
    ]);
    expect(launcherWindows({ appId: 'app_1', name: 'x' }, null)).toEqual([]);
  });

  it('[AAUI-AC-2] app.list-ui-windows reads the workspace apps that are not Teros MCAs', async () => {
    const find = mock(() => ({ toArray: async () => [{ appId: 'app_1' }] }));
    const db = { collection: () => ({ find }) } as any;
    const mcaService = {
      getApp: async () => ({ appId: 'app_1', mcaId: 'app.company-os', name: 'company-os' }),
      isAppVisibleTo: () => true,
    } as any;
    const bridge = { getAppUi: async () => null, getAppUiManifest: async () => UI };
    const handler = createListUiWindowsHandler(db, mcaService, bridge as any, { canAccess: async () => true } as any);
    const { windows } = await handler({ userId: 'user_1' } as WsHandlerContext, { workspaceId: 'work_1' });
    expect(windows.map((w) => w.window)).toEqual(['hq']);
    expect((find.mock.calls[0] as unknown[])[0]).toMatchObject({ ownerId: 'work_1' });
  });
});

describe('AAUI-REQ-3 — tool calls from a UI', () => {
  it('[AAUI-AC-3] sends the ui origin and answers structuredContent and content', async () => {
    const executeTool = mock(async () => ({
      output: '# Strategy',
      isError: false,
      mcaId: 'app.company-os',
      structuredContent: { objectives: [] },
    }));
    const app = { appId: 'app_1', mcaId: 'app.company-os', name: 'company-os', ownerId: 'work_1', scope: 'shared' };
    const mcaService = {
      getApp: async () => app,
      isAppVisibleTo: () => true,
      isAppBlockedInChannel: async () => false,
    } as any;
    const handler = createExecuteToolHandler(mcaService, { executeTool } as any, {
      canAccess: async () => true,
    } as any);
    const answer = (await handler({ userId: 'user_1' } as WsHandlerContext, {
      appId: 'app_1',
      tool: 'get-strategy-review',
      input: {},
      origin: { kind: 'ui', mount: 'm1', component: 'hq', extra: 'dropped' },
    })) as Record<string, unknown>;
    const context = (executeTool.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect(context.origin).toEqual({ kind: 'ui', mount: 'm1', component: 'hq' });
    expect(answer.structuredContent).toEqual({ objectives: [] });
    expect(answer.content).toBe('# Strategy');
  });

  it('[AAUI-AC-3] an origin that is not a UI is not sent', async () => {
    const executeTool = mock(async () => ({ output: '{}', isError: false, mcaId: 'x' }));
    const app = { appId: 'app_1', mcaId: 'x', name: 'x', ownerId: 'work_1', scope: 'shared' };
    const mcaService = {
      getApp: async () => app,
      isAppVisibleTo: () => true,
      isAppBlockedInChannel: async () => false,
    } as any;
    const handler = createExecuteToolHandler(mcaService, { executeTool } as any, {
      canAccess: async () => true,
    } as any);
    const answer = (await handler({ userId: 'u' } as WsHandlerContext, {
      appId: 'app_1',
      tool: 't',
      origin: { kind: 'model' },
    })) as Record<string, unknown>;
    expect(((executeTool.mock.calls[0] as unknown[])[2] as Record<string, unknown>).origin).toBeUndefined();
    expect(answer.structuredContent).toBeUndefined();
  });

  it('[AAUI-AC-3] Teros declares the UI host capabilities: windows and inline renderers yes', () => {
    expect(TEROS_HOST_CAPABILITIES.ui).toEqual({ bridge: [1], kit: [1], windows: true, renderers: true });
  });
});
