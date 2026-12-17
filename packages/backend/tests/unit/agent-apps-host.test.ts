/**
 * Teros as an Agent Apps Host (AAHOST).
 *
 * Spec: docs/specs/agent-apps/20261127_teros-host.md
 */

import { describe, expect, it } from 'bun:test';
import { FEATURE_FLAG_REGISTRY } from '@teros/shared';

describe('AAHOST — no feature flag turns the Station on or off', () => {
  it('[AAHOST-AC-1] the registry has no agent-apps.enabled', () => {
    expect(FEATURE_FLAG_REGISTRY['agent-apps.enabled']).toBeUndefined();
  });

  it('[AASTN-REQ-17] the move switches are not flags either, and with a Station serving every replacement nothing moves', async () => {
    expect(FEATURE_FLAG_REGISTRY['agent-apps.moved']).toBeUndefined();
    expect(FEATURE_FLAG_REGISTRY['agent-apps.moved.datetime']).toBeUndefined();
    const { McaService } = await import('../../src/services/mca-service');
    const { setStationAccess } = await import('../../src/services/station-access');
    setStationAccess({ servesApp: () => true } as never);
    try {
      const service = new McaService({ collection: () => ({ findOne: async () => ({ status: 'active' }) }) } as never);
      expect((await (service as any).movedMcasIn('work_any')).size).toBe(0);
    } finally {
      setStationAccess(null);
    }
  });

  it('[AAHOST-AC-1] the bridge and the move table read no agent-apps.enabled', () => {
    for (const file of ['services/agent-apps-bridge.ts', 'services/moved-mcas.ts']) {
      expect(readFileSync(join(import.meta.dir, '../../src', file), 'utf8')).not.toContain("'agent-apps.enabled'");
    }
  });
});

// ---------------------------------------------------------------------------
// AAHOST-REQ-1 (config) / AAHOST-REQ-2 — wiring by configured Stations
// ---------------------------------------------------------------------------

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import { afterEach, beforeEach } from 'bun:test';
import { config } from '../../src/config';
import { createContainer, Tokens } from '../../src/container';
import { registerDependencies } from '../../src/bootstrap/container-setup';
import { createHttpHandler } from '../../src/bootstrap/http-server';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaManager } from '../../src/services/mca-manager';

const SRC = join(import.meta.dir, '../../src');

describe('AAHOST — AGENT_APPS_ENABLED is gone', () => {
  it('[AAHOST-AC-1] config.ts reads no AGENT_APPS_ENABLED and has no agentApps.enabled', () => {
    const source = readFileSync(join(SRC, 'config.ts'), 'utf8');
    expect(source).not.toContain('AGENT_APPS_ENABLED');
    expect((config.agentApps as Record<string, unknown>).enabled).toBeUndefined();
  });
});

/** The real createHttpHandler edge, with every unrelated route stubbed. */
async function listen(agentAppsRoutes?: Parameters<typeof createHttpHandler>[0]['agentAppsRoutes']) {
  const handler = createHttpHandler({
    adminRoutes: async () => false,
    boardRoutes: async () => false,
    automateRoutes: async () => false,
    mcaCallbackRoutes: async () => false,
    providerOAuthRoutes: async () => false,
    g2Routes: async () => false,
    authHandler: {} as any,
    mcaAuthHandler: {} as any,
    githubWebhookHandler: {} as any,
    appWebhookHandler: {} as any,
    flowWebhookHandler: {} as any,
    uploadHandler: {} as any,
    mediaHandler: {} as any,
    fileHandler: {} as any,
    shareHandler: {} as any,
    eventHandler: {} as any,
    mcaEventSubscriptionService: {} as any,
    sessionManager: {} as any,
    mcaManager: null,
    agentAppsRoutes,
    db: {} as any,
  });
  const server: Server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe('AAHOST — the bridge is wired when a Station is configured', () => {
  const saved = {
    stations: config.agentApps.stations,
    defaultStationUrl: config.agentApps.defaultStationUrl,
    basePath: config.mca.basePath,
    volumesBasePath: config.volumes.basePath,
  };
  let mcaDir: string;
  let manager: { shutdown(): Promise<void> } | undefined;
  let server: Server | undefined;

  beforeEach(() => {
    mcaDir = mkdtempSync(join(tmpdir(), 'aahost-mcas-'));
    (config.mca as any).basePath = join(mcaDir, 'mcas');
    (config.volumes as any).basePath = join(mcaDir, 'volumes');
  });

  afterEach(async () => {
    (config.agentApps as any).stations = saved.stations;
    (config.agentApps as any).defaultStationUrl = saved.defaultStationUrl;
    (config.mca as any).basePath = saved.basePath;
    (config.volumes as any).basePath = saved.volumesBasePath;
    await manager?.shutdown();
    manager = undefined;
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
    rmSync(mcaDir, { recursive: true, force: true });
  });

  function resolveManager() {
    const container = createContainer();
    const fakeDb = { collection: () => ({}) } as any;
    registerDependencies(container, fakeDb, {} as any, {} as any, {} as any);
    const m = container.get(Tokens.McaManager) as any;
    manager = m;
    return m;
  }

  it('[AAHOST-AC-2] with one Station configured the container resolves AgentAppsBridge and the Station routes answer', async () => {
    (config.agentApps as any).stations = { s1: { url: 'http://127.0.0.1:1' } };
    (config.agentApps as any).defaultStationUrl = undefined;

    const m = resolveManager();
    expect(m).toBeInstanceOf(AgentAppsBridge);

    const routes = createAgentAppsRoutes({ db: { collection: () => ({}) } as any, bridge: m });
    const l = await listen(routes);
    server = l.server;
    const res = await fetch(`${l.baseUrl}/api/agent-apps/stations`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { stations: Array<{ id: string }> };
    expect(body.stations.map((s) => s.id)).toEqual(['s1']);
  });

  it('[AAHOST-AC-2] with no Station configured the container resolves McaManager and /api/agent-apps/announce is not found', async () => {
    (config.agentApps as any).stations = {};
    (config.agentApps as any).defaultStationUrl = undefined;

    const m = resolveManager();
    expect(m).toBeInstanceOf(McaManager);
    expect(m).not.toBeInstanceOf(AgentAppsBridge);

    // server-bootstrap creates the Station routes only when a Station is configured.
    const bootstrap = readFileSync(join(SRC, 'bootstrap/server-bootstrap.ts'), 'utf8');
    expect(bootstrap).toContain('const stationsConfigured = configuredStations(config.agentApps).length > 0');
    expect(bootstrap).toContain('if (stationsConfigured && mcaManager) {');

    const l = await listen(undefined);
    server = l.server;
    const res = await fetch(`${l.baseUrl}/api/agent-apps/announce`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(404);
  });

  it('[AAHOST-AC-2] a default Station URL alone counts as a configured Station', () => {
    (config.agentApps as any).stations = {};
    (config.agentApps as any).defaultStationUrl = 'http://127.0.0.1:1';
    expect(resolveManager()).toBeInstanceOf(AgentAppsBridge);
  });
});

// ---------------------------------------------------------------------------
// AAHOST-REQ-3 — a Station serves the app, the call goes to the Station
// ---------------------------------------------------------------------------

import { MongoClient, type Db } from 'mongodb';
import { FeatureFlagService } from '../../src/services/feature-flag-service';

const MCA_ID = 'mca.station-served';
const STATION_TOOLS = [
  { name: 'say-hello', description: 'Say hello', inputSchema: { type: 'object' as const, properties: {} } },
];

interface Calls {
  station: Array<{ appId: string; tool: string }>;
  local: Array<{ method: string; arg: string }>;
}

/** A bridge over a real Mongo (apps + feature flags), a fake Station adapter and a fake local manager. */
async function makeBridge(db: Db, opts: { stationFails?: boolean } = {}) {
  const calls: Calls = { station: [], local: [] };
  const featureFlags = new FeatureFlagService(db, () => true);
  const localManager = {
    registerApp: async (appId: string) => {
      calls.local.push({ method: 'registerApp', arg: appId });
      return null;
    },
    getToolsForApp: async (appId: string) => {
      calls.local.push({ method: 'getToolsForApp', arg: appId });
      return { tools: [], status: 'standby' as const };
    },
    getOrSpawn: async (appId: string) => {
      calls.local.push({ method: 'getOrSpawn', arg: appId });
      return { appId } as any;
    },
    executeTool: async (toolName: string) => {
      calls.local.push({ method: 'executeTool', arg: toolName });
      return { output: 'local', isError: false, mcaId: MCA_ID };
    },
    shutdown: async () => {},
  } as any;

  const bridge = new AgentAppsBridge(db, { stations: [], localManager, featureFlags });
  // Swap the Station adapter for a fake: it records calls and answers or fails.
  await (bridge as any).adapter.shutdown();
  (bridge as any).adapter = {
    callTool: async (appId: string, tool: string) => {
      calls.station.push({ appId, tool });
      if (opts.stationFails) throw new Error('Station responded 503');
      return { success: true, output: 'station' };
    },
    listTools: async () => [],
    warmup: async (appId: string) => {
      calls.station.push({ appId, tool: '(warmup)' });
      return { tools: [] };
    },
    shutdown: async () => {},
  };
  // A Station announced the app (what POST /api/agent-apps/announce does).
  bridge.setStaticToolsForMca(MCA_ID, STATION_TOOLS);
  return { bridge, calls };
}

async function installApp(db: Db, appId: string, workspaceId: string, name: string) {
  await db.collection('apps').insertOne({
    appId,
    mcaId: MCA_ID,
    ownerId: workspaceId,
    ownerType: 'workspace',
    installedBy: 'user_owner',
    name,
    status: 'active',
  });
}

describe('AAHOST — an app a Station serves goes to the Station in every workspace', () => {
  let client: MongoClient;
  let db: Db;
  const dbName = `teros_test_aahost_${Date.now()}`;

  beforeEach(async () => {
    client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017');
    await client.connect();
    db = client.db(dbName);
    await installApp(db, 'app_a', 'ws_a', 'hello-a');
    await installApp(db, 'app_b', 'ws_b', 'hello-b');
    await db.collection('apps').insertOne({
      appId: 'app_local',
      mcaId: 'mca.not-served',
      ownerId: 'ws_a',
      ownerType: 'workspace',
      installedBy: 'user_owner',
      name: 'local-app',
      status: 'active',
    });
  });

  afterEach(async () => {
    await db.dropDatabase();
    await client.close();
  });

  it('[AAHOST-AC-3] an announced app is called on the Station in every workspace, with no flag set', async () => {
    const { bridge, calls } = await makeBridge(db);

    const a = await bridge.getToolsForApp('app_a');
    expect(a.tools.map((t) => t.name)).toEqual(['hello-a_say-hello']);
    const b = await bridge.getToolsForApp('app_b');
    expect(b.tools.map((t) => t.name)).toEqual(['hello-b_say-hello']);

    const r1 = await bridge.executeTool('hello-a_say-hello', {}, { appId: 'app_a', userId: 'user_a', workspaceId: 'ws_a' });
    expect(r1.output).toBe('station');
    const r2 = await bridge.executeTool('hello-b_say-hello', {}, { appId: 'app_b', userId: 'user_b', workspaceId: 'ws_b' });
    expect(r2.output).toBe('station');
    expect(calls.station).toEqual([
      { appId: 'app_a', tool: 'say-hello' },
      { appId: 'app_b', tool: 'say-hello' },
    ]);

    expect(await bridge.registerApp('app_b')).not.toBeNull();
    await bridge.getOrSpawn('app_b');
    expect(calls.station.at(-1)).toEqual({ appId: 'app_b', tool: '(warmup)' });
    expect(calls.local).toEqual([]);
    expect(await bridge.routesThroughStation('app_a', 'user_a')).toBe(true);
  });

  it('[AAHOST-AC-4] every member of the workspace reaches the Station: there is no per-user switch', async () => {
    const { bridge, calls } = await makeBridge(db);
    const mine = await bridge.executeTool('hello-a_say-hello', {}, { appId: 'app_a', userId: 'user_pablo', workspaceId: 'ws_a' });
    const theirs = await bridge.executeTool('hello-a_say-hello', {}, { appId: 'app_a', userId: 'user_marianne', workspaceId: 'ws_a' });
    expect([mine.output, theirs.output]).toEqual(['station', 'station']);
    expect(calls.local).toEqual([]);
  });

  it('[AAHOST-AC-6] a Station error is returned as the tool\'s error and the local manager is not called', async () => {
    const { bridge, calls } = await makeBridge(db, { stationFails: true });

    const result = await bridge.executeTool('hello-a_say-hello', {}, { appId: 'app_a', userId: 'user_a' });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('Station responded 503');
    expect(calls.station).toHaveLength(1);
    expect(calls.local).toEqual([]);
  });

  it('[AAHOST-AC-10] an app no Station serves takes the local path for every call', async () => {
    const { bridge, calls } = await makeBridge(db);
    await bridge.getToolsForApp('app_local');
    await bridge.registerApp('app_local');
    await bridge.getOrSpawn('app_local');
    const r = await bridge.executeTool('local-app_run', {}, { appId: 'app_local', userId: 'user_a' });
    expect(r.output).toBe('local');
    expect(calls.station).toEqual([]);
    expect(calls.local.map((c) => c.method)).toEqual(['getToolsForApp', 'registerApp', 'getOrSpawn', 'executeTool']);
    expect(await bridge.routesThroughStation('app_local', 'user_a')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AAHOST-REQ-4 — Host Capabilities at handshake
// ---------------------------------------------------------------------------

import { z } from 'zod';

/**
 * Copy of `HostCapabilitiesSchema` from agentapps
 * (packages/protocol/src/control-plane.ts, agentapps HOSTCAP and IFACE). Teros does not
 * depend on @agentapps packages, so the shape is checked here.
 */
const HostCapabilitiesSchema = z.object({
  directConnection: z.literal(false),
  ui: z
    .object({
      components: z.union([z.boolean(), z.array(z.string())]).optional(),
      appComponents: z.boolean().optional(),
      screens: z.boolean().optional(),
      // agentapps IFACE 2.2.0 (AAUI-REQ-5)
      bridge: z.array(z.number().int().positive()).optional(),
      kit: z.array(z.number().int().positive()).optional(),
      renderers: z.boolean().optional(),
      windows: z.boolean().optional(),
    })
    .optional(),
  multiUser: z.boolean().optional(),
  push: z.boolean().optional(),
  prompts: z.array(z.enum(['auth', 'secret', 'url'])).optional(),
  storage: z.boolean().optional(),
  objects: z.boolean().optional(),
  volume: z.boolean().optional(),
  profile: z.boolean().optional(),
  intents: z.boolean().optional(),
  hooks: z
    .object({ points: z.array(z.string()), supports: z.record(z.string(), z.boolean()) })
    .optional(),
});

describe('AAHOST — Host Capabilities at handshake', () => {
  it('[AAHOST-AC-7] the initialize message parses with HostCapabilitiesSchema and carries no platformActions', async () => {
    let received: any;
    const gotInitialize = new Promise<void>((resolveInit) => {
      const station = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const msg = JSON.parse(Buffer.concat(chunks).toString());
          if (msg.type === 'initialize') {
            received = msg;
            resolveInit();
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'r1', type: 'initialized', negotiatedVersion: '2.0' }));
        });
      });
      station.listen(0, '127.0.0.1', () => {
        const addr = station.address() as { port: number };
        const bridge = new AgentAppsBridge({ collection: () => ({}) } as any, {
          stations: [{ id: 's1', url: `http://127.0.0.1:${addr.port}` }],
          featureFlags: { resolve: async () => false },
        });
        gotInitialize.finally(async () => {
          await bridge.shutdown();
          station.close();
        });
      });
    });
    await gotInitialize;

    const pkg = JSON.parse(readFileSync(join(import.meta.dir, '../../package.json'), 'utf8'));
    expect(received.host).toEqual({ name: 'teros', version: pkg.version });
    expect(HostCapabilitiesSchema.strict().parse(received.capabilities)).toEqual({
      directConnection: false,
      multiUser: true,
      // AAUI-REQ-5: windows on the web, no inline renderers yet.
      ui: { bridge: [1], kit: [1], windows: true, renderers: true },
    });
    expect(received.capabilities).not.toHaveProperty('platformActions');
    expect(JSON.stringify(received)).not.toContain('platformActions');
  });
});

// ---------------------------------------------------------------------------
// AAHOST-REQ-5 — retired messages are gone
// ---------------------------------------------------------------------------

import * as agentAppsClient from '../../src/services/agent-apps';
import * as protocolClient from '../../src/services/agent-apps/protocol-client';
import { AgentAppsManager } from '../../src/services/agent-apps/agent-apps-manager';

describe('AAHOST — retired UI resource messages', () => {
  it('[AAHOST-AC-8] the client exports no UI resource functions', () => {
    for (const name of ['listUiResources', 'getUiResource', 'submitUiResource']) {
      expect(agentAppsClient).not.toHaveProperty(name);
      expect(protocolClient).not.toHaveProperty(name);
      expect(AgentAppsManager.prototype).not.toHaveProperty(name);
    }
    const sources = ['protocol-client.ts', 'agent-apps-manager.ts', 'index.ts', 'types.ts']
      .map((f) => readFileSync(join(SRC, 'services/agent-apps', f), 'utf8'))
      .join('\n');
    expect(sources).not.toMatch(/ui_resource|UiResource/);
  });
});

// ---------------------------------------------------------------------------
// AAHOST-REQ-6 — Requests Teros did not declare
// ---------------------------------------------------------------------------

import { createAgentAppsStorageRoutes } from '../../src/routes/agent-apps-storage-routes';

describe('AAHOST — Requests for undeclared features', () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  it('[AAHOST-AC-9] the MCA 1.0 storage routes under /api/agent-apps/* are unaffected', async () => {
    const seen: Array<{ type: string }> = [];
    const storageRoutes = createAgentAppsStorageRoutes({
      db: {
        collection: () => ({
          findOne: async () => ({ appId: 'app_1', mcaId: 'mca.x', ownerId: 'ws_1' }),
        }),
      } as any,
      callbackHandlers: {
        handle: async (req: { type: string }) => {
          seen.push(req);
          return { success: true, document: null };
        },
      } as any,
      containerManager: {
        verifyCallbackToken: () => true,
        getInfo: () => ({ mcaId: 'mca.x' }),
      } as any,
    });
    const handler = createHttpHandler({
      adminRoutes: async () => false,
      boardRoutes: async () => false,
      automateRoutes: async () => false,
      mcaCallbackRoutes: async () => false,
      providerOAuthRoutes: async () => false,
      g2Routes: async () => false,
      authHandler: {} as any,
      mcaAuthHandler: {} as any,
      githubWebhookHandler: {} as any,
      appWebhookHandler: {} as any,
      flowWebhookHandler: {} as any,
      uploadHandler: {} as any,
      mediaHandler: {} as any,
      fileHandler: {} as any,
      shareHandler: {} as any,
      eventHandler: {} as any,
      mcaEventSubscriptionService: {} as any,
      sessionManager: {} as any,
      mcaManager: null,
      agentAppsStorageRoutes: storageRoutes,
      db: {} as any,
    });
    server = createServer(handler);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/agent-apps/storage/get`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok', 'X-App-Id': 'app_1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ installationId: 'app_1', collection: 'notes', id: 'n1' }),
    });
    expect(seen.map((r) => r.type)).toEqual(['storage_get']);
    expect(((await res.json()) as { code?: string }).code).not.toBe('NOT_SUPPORTED');
  });
});
