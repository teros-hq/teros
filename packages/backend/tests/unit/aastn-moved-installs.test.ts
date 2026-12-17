/**
 * The apps people install themselves, moved (AASTN-REQ-20): connectors and
 * user Teros apps, several installs of one MCA per Workspace.
 *
 *   bridge.executeTool → (Station stand-in) the real relay app of the MCA
 *   from packages/agent-apps-station → HTTP POST /api/agent-apps/mca-relay
 *   (the real route) → bridge.runMcaRelay → local MCA manager (a stand-in for
 *   the container of the installed app the replacement was made for).
 *
 * Plus what people see: one row per app in the Apps list, the app they
 * installed (its credentials, its settings), whatever the list says.
 *
 * Spec: docs/specs/agent-apps/20261127_teros-station.md
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Db } from 'mongodb';
import { CONNECTOR_MCA_IDS, DORMANT_MCA_IDS, isCloudEdition, MCA_MOVES, mcaMoveOf, relayAppIdOf, reportedMcaId, USER_MCA_IDS } from '@teros/shared';
import { mcaApp } from '../../../agent-apps-station/src/apps/mca-app';
import { createGetAppsHandler } from '../../src/handlers/domains/agent/get-apps';
import { createGrantAccessHandler } from '../../src/handlers/domains/app/grant-access';
import { createListAgentAccessHandler } from '../../src/handlers/domains/app/list-agent-access';
import { createListAppsHandler } from '../../src/handlers/domains/app/list';
import { createRevokeAccessHandler } from '../../src/handlers/domains/app/revoke-access';
import { createListWorkspaceAppsHandler } from '../../src/handlers/domains/workspace/list-apps';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { cloudWithoutInstanceEnable } from '../../src/handlers/domains/admin-community';
import { instanceEnabledMcas, manifestToCatalogEntry } from '../../src/scripts/sync-mcas';
import { AgentAppsBridge } from '../../src/services/agent-apps-bridge';
import { McaService } from '../../src/services/mca-service';
import { grantsOfMcaApp } from '../../src/services/moved-mca-grants';
import { isMovedReplacement } from '../../src/services/moved-mcas';
import { setStationAccess } from '../../src/services/station-access';
import { InMemoryDb } from './_in-memory-db';

type Json = Record<string, any>;

const WS = 'work_w2';
const OWNER = 'user_owner';
const AGENTS = ['agent_ada', 'agent_bob'];
const TOKEN = 'station-token';
const LIST = 'agent-apps.moved';
const MCAS_DIR = join(import.meta.dir, '../../../../mcas');
const GITHUB = 'mca.github';
const WEBFETCH = 'mca.teros.webfetch';
const REMOTE = 'mca.teros.remote';
const MCAS = [GITHUB, WEBFETCH];
const FROZEN: string[] = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/mca-ids-frozen.json'), 'utf8'));
const NOW = '2026-12-12T00:00:00.000Z';

const toolsOf = (mcaId: string) =>
  JSON.parse(readFileSync(join(MCAS_DIR, mcaId, 'tools.json'), 'utf8')).tools as Json[];
const manifestOf = (mcaId: string) => JSON.parse(readFileSync(join(MCAS_DIR, mcaId, 'manifest.json'), 'utf8'));

function seed(): InMemoryDb {
  const db = new InMemoryDb();
  db.seed('workspaces', [{ workspaceId: WS, ownerId: OWNER, status: 'active' }]);
  db.seed('users', [{ userId: OWNER, role: 'user', privateWorkspaceId: WS }]);
  db.seed('workspace_members', [{ workspaceId: WS, userId: OWNER, role: 'admin' }]);
  db.seed(
    'agents',
    AGENTS.map((agentId) => ({ agentId, name: agentId, ownerId: OWNER, workspaceId: WS, status: 'active' })),
  );
  db.seed('mca_catalog', [
    ...MCAS.map((mcaId) => ({
      mcaId,
      name: manifestOf(mcaId).name,
      description: `${mcaId} as installed`,
      icon: `${mcaId}.svg`,
      status: 'active',
      availability: { ...manifestOf(mcaId).availability },
    })),
    ...MCAS.map((mcaId) => ({
      mcaId: relayAppIdOf(mcaId),
      name: manifestOf(mcaId).name,
      status: 'active',
      runtime: { transport: 'agent-apps' },
      availability: { enabled: true, system: false, hidden: isMovedReplacement(relayAppIdOf(mcaId)), multi: true, role: 'user' },
    })),
  ]);
  const app = (appId: string, mcaId: string, name: string, extra: Json = {}) => ({
    appId,
    mcaId,
    ownerId: WS,
    ownerType: 'workspace',
    installedBy: OWNER,
    scope: 'shared',
    name,
    status: 'active',
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
  });
  // Two installs of GitHub (two accounts) and one webfetch, as people install them.
  db.seed('apps', [
    app('app_gh1', GITHUB, 'github', {
      auth: { type: 'oauth2', connected: true },
      context: 'Use the teros-hq org.',
      permissions: { tools: { 'delete-repository': 'forbid', 'get-user': 'allow' }, defaultPermission: 'ask' },
    }),
    app('app_gh2', GITHUB, 'github-work', { auth: { type: 'oauth2', connected: true } }),
    app('app_wf', WEBFETCH, 'webfetch'),
  ]);
  db.seed('agent_app_access', [
    { agentId: 'agent_ada', appId: 'app_gh1', grantedBy: OWNER, grantedAt: NOW },
    { agentId: 'agent_bob', appId: 'app_gh2', grantedBy: OWNER, grantedAt: NOW },
    { agentId: 'agent_ada', appId: 'app_wf', grantedBy: OWNER, grantedAt: NOW },
  ]);
  return db;
}

function state(db: InMemoryDb) {
  const apps = db.collection('apps').docs;
  const byId = new Map(apps.map((a) => [a.appId, a]));
  return {
    apps: apps.map((a) => `${a.mcaId}:${a.name}${a.relayOf ? `<${a.relayOf}` : ''}`).sort(),
    grants: db
      .collection('agent_app_access')
      .docs.map((g) => `${g.agentId} -> ${byId.get(g.appId)?.mcaId} (${byId.get(g.appId)?.name})`)
      .sort(),
  };
}

const twinOf = (db: InMemoryDb, appId: string) => db.collection('apps').docs.find((a) => a.relayOf === appId)!;
const appOf = (db: InMemoryDb, appId: string) => db.collection('apps').docs.find((a) => a.appId === appId)!;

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

describe('AASTN-REQ-20 — the user and connector families of the table', () => {
  const manifests = readdirSync(MCAS_DIR)
    .filter((id) => existsSync(join(MCAS_DIR, id, 'manifest.json')))
    .map((id) => ({ id, availability: manifestOf(id).availability ?? {} }));
  const inTree = (mcaId: string) => existsSync(join(MCAS_DIR, mcaId, 'manifest.json'));
  const otherFamilies = new Set(
    MCA_MOVES.filter(
      (m) => ![...CONNECTOR_MCA_IDS, ...USER_MCA_IDS, ...DORMANT_MCA_IDS].includes(m.mcaId as never),
    ).map((m) => m.mcaId),
  );

  it('[AASTN-AC-37] connectors.ts lists every MCA outside mca.teros.* that its manifest enables', () => {
    const derived = manifests
      .filter((m) => !m.id.startsWith('mca.teros.') && m.availability.enabled !== false)
      .map((m) => m.id)
      .sort();
    expect(CONNECTOR_MCA_IDS.filter(inTree).sort()).toEqual(derived);
    if (isCloudEdition()) {
      expect([...CONNECTOR_MCA_IDS].sort()).toEqual(derived);
      expect(derived).toHaveLength(64);
    }
  });

  it('[AASTN-AC-40] user.ts lists every enabled mca.teros.* MCA of no other family, remote included', () => {
    const derived = manifests
      .filter((m) => m.id.startsWith('mca.teros.') && m.availability.enabled !== false)
      .map((m) => m.id)
      .filter((id) => !otherFamilies.has(id))
      .sort();
    expect(USER_MCA_IDS.filter(inTree).sort()).toEqual(derived);
    if (isCloudEdition()) expect([...USER_MCA_IDS].sort()).toEqual(derived);
    expect(derived).toContain(REMOTE);
  });

  it('[AASTN-AC-41] dormant.ts lists every MCA its manifest disables', () => {
    const derived = manifests
      .filter((m) => m.availability.enabled === false)
      .map((m) => m.id)
      .sort();
    expect([...DORMANT_MCA_IDS].sort()).toEqual(derived);
    expect(derived).toEqual(['mca.monday', 'mca.sentry', 'mca.teros.email', 'mca.todoist']);
  });

  it('[AASTN-AC-41] unset, the catalogue stores a disabled MCA disabled; listed in TEROS_ENABLE_MCAS, enabled; editions still apply', () => {
    const entry = (mcaId: string, here: ReadonlySet<string>, edition: 'cloud' | 'self-hosted' = 'cloud') =>
      manifestToCatalogEntry(manifestOf(mcaId), mcaId, [], [], [], undefined, edition, here);
    expect(instanceEnabledMcas(undefined).size).toBe(0);
    expect(instanceEnabledMcas('')).toEqual(new Set());
    expect(instanceEnabledMcas(' mca.monday, mca.todoist ,')).toEqual(new Set(['mca.monday', 'mca.todoist']));
    for (const id of DORMANT_MCA_IDS) {
      expect(entry(id, instanceEnabledMcas(undefined)).availability.enabled).toBe(false);
      expect(entry(id, instanceEnabledMcas(undefined)).status).toBe('disabled');
      expect(entry(id, new Set([id])).availability.enabled).toBe(true);
      expect(entry(id, new Set([id])).status).toBe('active');
    }
    expect(entry('mca.monday', new Set(['mca.todoist'])).availability.enabled).toBe(false);
    expect(entry('mca.teros.admin.community', new Set(), 'cloud').availability.enabled).toBe(false);
    expect(entry('mca.teros.admin.community', new Set(['mca.teros.admin.community']), 'cloud').availability.enabled).toBe(true);
    expect(entry('mca.teros.admin.community', new Set(['mca.teros.admin.community']), 'cloud').status).toBe('active');
    expect(entry('mca.teros.admin.community', new Set(), 'self-hosted').availability.enabled).toBe(true);
  });

  it.if(isCloudEdition())('[AASTN-AC-41] on the cloud edition admin.community actions refuse unless TEROS_ENABLE_MCAS lists it', () => {
    expect(cloudWithoutInstanceEnable(new Set())).toBe(true);
    expect(cloudWithoutInstanceEnable(new Set(['mca.monday']))).toBe(true);
    expect(cloudWithoutInstanceEnable(new Set(['mca.teros.admin.community']))).toBe(false);
    expect(cloudWithoutInstanceEnable(instanceEnabledMcas(undefined))).toBe(true);
  });

  it('[AASTN-AC-37] every line is relay, a subset of the frozen ids; a connector replacement is app.mca.*, never its namesake id', () => {
    for (const mcaId of [...USER_MCA_IDS, ...CONNECTOR_MCA_IDS, ...DORMANT_MCA_IDS]) {
      const move = mcaMoveOf(mcaId)!;
      expect(move).toEqual({ mcaId, appId: relayAppIdOf(mcaId), mode: 'relay' });
      expect(FROZEN).toContain(mcaId);
      expect(isMovedReplacement(move.appId)).toBe(true);
      expect(reportedMcaId(move.appId)).toBe(mcaId);
    }
    expect(relayAppIdOf('mca.github')).toBe('app.mca.github');
    expect(relayAppIdOf('mca.teros.webfetch')).toBe('app.teros.webfetch');
  });
});

describe('AASTN-REQ-20 — installed apps moved by the flag list', () => {
  let db: InMemoryDb;
  let flags: Record<string, unknown>;
  let service: McaService;
  let bridge: AgentAppsBridge;
  let server: Server;
  let backendUrl: string;
  let localCalls: Array<{ toolName: string; input: Json; context: Json }>;
  let featureFlags: { resolve: (key: string, ctx: { workspaceId?: string }) => Promise<unknown> };
  const relayApps = new Map<string, (msg: Json) => Promise<Json>>();
  const policies = new Map<string, Json>();
  const ctx = { userId: OWNER } as never;

  const localManager = {
    registerApp: async (appId: string) => {
      const app = db.collection('apps').docs.find((a) => a.appId === appId);
      if (!app) return null;
      const mapping = new Map(toolsOf(app.mcaId).map((t) => [`${app.name}_${t.name.replace(/_/g, '-')}`, t.name]));
      return { appId, mcaId: app.mcaId, appName: app.name, toolNameMapping: mapping, tools: [], status: 'standby' };
    },
    executeTool: async (toolName: string, input: Json, context: Json) => {
      localCalls.push({ toolName, input, context });
      return { output: `${toolName} answered in ${context.appId}`, isError: false, mcaId: 'x' };
    },
    shutdown: async () => {},
  };

  async function provisionAll() {
    for (const agentId of AGENTS) await service.ensureProvisionedApps(agentId, WS);
  }

  async function moveOn(list: string[] = MCAS) {
    setStationAccess(bridge);
    flags[LIST] = list;
    await provisionAll();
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
    featureFlags = {
      resolve: async (key: string, c: { workspaceId?: string }) => (c.workspaceId === WS ? (flags[key] ?? false) : false),
    };
    service = new McaService(db as unknown as Db, { featureFlags: featureFlags as never });
    bridge = new AgentAppsBridge(db as unknown as Db, {
      stations: [],
      localManager: localManager as never,
      featureFlags: featureFlags as never,
    });
    await (bridge as any).adapter.shutdown();
    relayApps.clear();
    policies.clear();
    for (const mcaId of MCAS) {
      const move = mcaMoveOf(mcaId)!;
      const send = spawn(await mcaApp(move, { backend: { url: backendUrl, token: TOKEN } }));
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
      callTool: async (appId: string, tool: string, input: Json, c: Json) => {
        const catalogId = db.collection('apps').docs.find((a) => a.appId === appId)?.mcaId ?? appId;
        const res = await relayApps.get(catalogId)!({
          type: 'tool_call',
          tool,
          arguments: input,
          context: { userId: c.userId, installationId: c.installationId, agentId: c.agentId, requestId: c.requestId },
        });
        return res.success === false
          ? { success: false, output: `[${res.error.code}] ${res.error.message}` }
          : { success: true, output: res.result };
      },
      getAgentPolicy: async (appId: string, _owner: string, agentId: string) => policies.get(`${appId}:${agentId}`) ?? null,
      putAgentPolicy: async (appId: string, _owner: string, agentId: string, policy: Json) => {
        policies.set(`${appId}:${agentId}`, policy);
      },
      listTools: async () => [],
      shutdown: async () => {},
    };
  });

  afterEach(() => setStationAccess(null));

  it('[AASTN-AC-38] an empty list leaves the installed apps exactly as today, with the Station there', async () => {
    const before = state(db);
    await provisionAll();
    expect(state(db)).toEqual(before);
    setStationAccess(bridge);
    await provisionAll();
    expect(state(db)).toEqual(before);
    expect(db.collection('apps').docs).toHaveLength(3);
  });

  it('[AASTN-AC-38] listed, each installed app gets its own replacement with its name, grants and settings; the app keeps its credentials; off again, all back', async () => {
    const before = state(db);
    await moveOn();
    expect(state(db)).toEqual({
      apps: [
        'app.mca.github:github-work<app_gh2',
        'app.mca.github:github<app_gh1',
        'app.teros.webfetch:webfetch<app_wf',
        'mca.github:github-moved',
        'mca.github:github-work-moved',
        'mca.teros.webfetch:webfetch-moved',
      ],
      grants: [
        'agent_ada -> app.mca.github (github)',
        'agent_ada -> app.teros.webfetch (webfetch)',
        'agent_bob -> app.mca.github (github-work)',
      ],
    });
    const twin = twinOf(db, 'app_gh1');
    expect(twin).toMatchObject({
      mcaId: 'app.mca.github',
      movedFrom: GITHUB,
      relayOf: 'app_gh1',
      scope: 'shared',
      installedBy: OWNER,
      context: 'Use the teros-hq org.',
      permissions: { tools: { 'delete-repository': 'forbid', 'get-user': 'allow' }, defaultPermission: 'ask' },
    });
    expect(twin.auth).toBeUndefined();
    expect(appOf(db, 'app_gh1').auth).toEqual({ type: 'oauth2', connected: true });
    // The parked app's container still reports the agent it serves: its own replacement's only.
    expect(await grantsOfMcaApp(db as unknown as Db, { appId: 'app_gh1' })).toEqual([{ agentId: 'agent_ada' }]);
    expect(await grantsOfMcaApp(db as unknown as Db, { appId: 'app_gh2' })).toEqual([{ agentId: 'agent_bob' }]);

    // Idempotent: a second provisioning changes nothing.
    const once = state(db);
    await provisionAll();
    expect(state(db)).toEqual(once);

    // Off: the apps are back under their names with their agents; the replacements stay parked.
    flags[LIST] = [];
    await provisionAll();
    const off = state(db);
    expect(off.grants).toEqual(before.grants);
    for (const name of ['github', 'github-work', 'webfetch']) expect(off.apps.filter((a) => a.endsWith(`:${name}`))).toHaveLength(1);
    expect(appOf(db, 'app_gh1').name).toBe('github');

    // On again: the same replacements, no new rows.
    const twinIds = db.collection('apps').docs.filter((a) => a.relayOf).map((a) => a.appId).sort();
    flags[LIST] = MCAS;
    await provisionAll();
    expect(state(db)).toEqual(once);
    expect(db.collection('apps').docs.filter((a) => a.relayOf).map((a) => a.appId).sort()).toEqual(twinIds);
  });

  it('[AASTN-AC-38] two installs of one MCA each relay to their own container', async () => {
    await moveOn();
    for (const [appId, name, agentId] of [
      ['app_gh1', 'github', 'agent_ada'],
      ['app_gh2', 'github-work', 'agent_bob'],
    ] as const) {
      localCalls = [];
      const twin = twinOf(db, appId);
      const result = await bridge.executeTool(`${name}_get-user`, {}, {
        appId: twin.appId,
        agentId,
        userId: OWNER,
        workspaceId: WS,
        channelId: 'ch_1',
      });
      expect(localCalls).toHaveLength(1);
      expect(localCalls[0].toolName).toBe(`${name}-moved_get-user`);
      expect(localCalls[0].context).toMatchObject({ appId, agentId, userId: OWNER, channelId: 'ch_1' });
      expect(result).toEqual({ output: `${name}-moved_get-user answered in ${appId}`, isError: false, mcaId: GITHUB });
    }
    localCalls = [];
    const fetched = await bridge.executeTool('webfetch_webfetch', { url: 'https://example.com' }, {
      appId: twinOf(db, 'app_wf').appId,
      agentId: 'agent_ada',
      userId: OWNER,
      workspaceId: WS,
    });
    expect(localCalls[0].context.appId).toBe('app_wf');
    expect(fetched.mcaId).toBe(WEBFETCH);
  });

  it('[AASTN-AC-40] a relayed remote call runs in the parked remote app, the one its device is bound to', async () => {
    const manifest = manifestOf(REMOTE);
    db.collection('mca_catalog').docs.push(
      { mcaId: REMOTE, name: manifest.name, status: 'active', availability: { ...manifest.availability } },
      {
        mcaId: relayAppIdOf(REMOTE),
        name: manifest.name,
        status: 'active',
        runtime: { transport: 'agent-apps' },
        availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' },
      },
    );
    db.collection('apps').docs.push({
      appId: 'app_rm',
      mcaId: REMOTE,
      ownerId: WS,
      ownerType: 'workspace',
      installedBy: OWNER,
      scope: 'shared',
      name: 'midgar',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    });
    db.collection('agent_app_access').docs.push({ agentId: 'agent_ada', appId: 'app_rm', grantedBy: OWNER, grantedAt: NOW });
    const move = mcaMoveOf(REMOTE)!;
    const send = spawn(await mcaApp(move, { backend: { url: backendUrl, token: TOKEN } }));
    relayApps.set(move.appId, send);
    const listed = (await send({ type: 'list_tools' })).tools as Json[];
    expect(listed.map((t) => t.name)).toEqual(toolsOf(REMOTE).map((t) => t.name).filter((n: string) => !n.startsWith('_')));
    bridge.setStaticToolsForMca(
      move.appId,
      listed.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object' as const, properties: {} } })),
    );
    await moveOn([REMOTE]);
    const twin = twinOf(db, 'app_rm');
    expect(twin).toMatchObject({ mcaId: 'app.teros.remote', name: 'midgar', relayOf: 'app_rm', movedFrom: REMOTE });
    const result = await bridge.executeTool('midgar_device-status', {}, {
      appId: twin.appId,
      agentId: 'agent_ada',
      userId: OWNER,
      workspaceId: WS,
    });
    expect(localCalls).toHaveLength(1);
    expect(localCalls[0].toolName).toBe('midgar-moved_device-status');
    expect(localCalls[0].context.appId).toBe('app_rm');
    expect(result).toEqual({ output: 'midgar-moved_device-status answered in app_rm', isError: false, mcaId: REMOTE });
  });

  it('[AASTN-AC-39] the Apps list, the agent apps and the access list show one row per app: the app people installed', async () => {
    await moveOn();
    const ws = { canAccess: async () => true } as never;
    const listed = (await createListWorkspaceAppsHandler(ws, service)(ctx, { workspaceId: WS })).apps;
    expect(listed.map((a: Json) => [a.appId, a.name, a.mcaId]).sort()).toEqual([
      ['app_gh1', 'github', GITHUB],
      ['app_gh2', 'github-work', GITHUB],
      ['app_wf', 'webfetch', WEBFETCH],
    ]);
    const mine = (await createListAppsHandler(db as unknown as Db, service)(ctx, {})).apps;
    expect(mine.map((a: Json) => [a.appId, a.name]).sort()).toEqual([
      ['app_gh1', 'github'],
      ['app_gh2', 'github-work'],
      ['app_wf', 'webfetch'],
    ]);
    const agentApps = (await createGetAppsHandler(service, db as unknown as Db)(ctx, { agentId: 'agent_ada', workspaceId: WS })).apps;
    expect(agentApps.map((a: Json) => [a.appId, a.name, a.mcaId, a.icon]).sort()).toEqual([
      ['app_gh1', 'github', GITHUB, `${GITHUB}.svg`],
      ['app_wf', 'webfetch', WEBFETCH, `${WEBFETCH}.svg`],
    ]);
    const access = (await createListAgentAccessHandler(service, db as unknown as Db)(ctx, { appId: 'app_gh1' })).agents;
    expect(access.map((a: Json) => [a.agentId, a.hasAccess])).toEqual([
      ['agent_ada', true],
      ['agent_bob', false],
    ]);

    // Off: the same rows, ids and names.
    flags[LIST] = [];
    await provisionAll();
    const offListed = (await createListWorkspaceAppsHandler(ws, service)(ctx, { workspaceId: WS })).apps;
    expect(offListed.map((a: Json) => [a.appId, a.name, a.mcaId]).sort()).toEqual(
      listed.map((a: Json) => [a.appId, a.name, a.mcaId]).sort(),
    );
  });

  it('[AASTN-AC-39] what people change on the app while it is moved reaches its replacement: grants, name, tool permissions, instructions, uninstall', async () => {
    await moveOn();
    const twin = twinOf(db, 'app_gh1');
    (service as any).canManageAppAccess = async () => true;
    (service as any).workspaceService = { getWorkspace: async () => ({ workspaceId: WS, ownerId: OWNER }) };

    await createGrantAccessHandler(service)(ctx, { agentId: 'agent_bob', appId: 'app_gh1' });
    expect(state(db).grants).toContain('agent_bob -> app.mca.github (github)');
    expect(db.collection('agent_app_access').docs.filter((g) => g.appId === 'app_gh1')).toEqual([]);
    await createRevokeAccessHandler(service)(ctx, { agentId: 'agent_bob', appId: 'app_gh1' });
    expect(state(db).grants).not.toContain('agent_bob -> app.mca.github (github)');

    expect(await service.renameApp('app_gh1', OWNER, 'gh')).toEqual({ success: true });
    expect([appOf(db, twin.appId).name, appOf(db, 'app_gh1').name]).toEqual(['gh', 'gh-moved']);
    expect(await service.renameApp('app_gh1', OWNER, 'github-work')).toMatchObject({ success: false });

    await service.updateToolPermission('app_gh1', 'gh_get-user', 'forbid');
    expect(appOf(db, 'app_gh1').permissions.tools['get-user']).toBe('forbid');
    expect(appOf(db, twin.appId).permissions.tools['get-user']).toBe('forbid');
    // The agents' Station Policy on the replacement says so too.
    expect(JSON.stringify(policies.get(`${twin.appId}:agent_ada`)?.rules)).toContain('get-user');

    expect(await service.updateAppContext('app_gh1', OWNER, 'Only read.')).toEqual({ success: true });
    expect(appOf(db, twin.appId).context).toBe('Only read.');

    // Off: the name people gave it while moved is the app's.
    flags[LIST] = [];
    await provisionAll();
    expect(appOf(db, 'app_gh1').name).toBe('gh');

    expect(await service.deleteApp('app_gh1', OWNER)).toEqual({ success: true });
    expect(db.collection('apps').docs.filter((a) => a.relayOf === 'app_gh1')).toEqual([]);
  });

  it('[AASTN-AC-38] a provisioned MCA with a second install: the provisioned app swaps as before, the second gets its own replacement and container', async () => {
    const FS = 'mca.teros.filesystem';
    const FS_APP = relayAppIdOf(FS);
    db.collection('mca_catalog').docs.push(
      { mcaId: FS, name: 'Filesystem', status: 'active', availability: { ...manifestOf(FS).availability } },
      { mcaId: FS_APP, name: 'Filesystem', status: 'active', runtime: { transport: 'agent-apps' }, availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' } },
    );
    for (const agent of db.collection('agents').docs) agent.enabledSystemApps = [FS];
    const send = spawn(await mcaApp(mcaMoveOf(FS)!, { backend: { url: backendUrl, token: TOKEN } }));
    relayApps.set(FS_APP, send);
    bridge.setStaticToolsForMca(
      FS_APP,
      ((await send({ type: 'list_tools' })).tools as Json[]).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: { type: 'object' as const, properties: t.parameters?.properties ?? {} },
      })),
    );
    await provisionAll();
    const provisioned = db.collection('apps').docs.find((a) => a.mcaId === FS)!;
    db.collection('apps').docs.push({
      appId: 'app_fs2',
      mcaId: FS,
      ownerId: WS,
      ownerType: 'workspace',
      installedBy: OWNER,
      scope: 'shared',
      name: 'files-two',
      status: 'active',
      createdAt: '2099-01-01T00:00:00.000Z',
      updatedAt: NOW,
    });
    await service.grantAccess({ agentId: 'agent_bob', appId: 'app_fs2', grantedBy: OWNER });

    await moveOn([FS]);
    const fsState = state(db).apps.filter((a) => a.includes('filesystem') || a.includes('files-two'));
    expect(fsState).toEqual([
      'app.teros.filesystem:files-two<app_fs2',
      'app.teros.filesystem:filesystem',
      'mca.teros.filesystem:files-two-moved',
      'mca.teros.filesystem:filesystem-moved',
    ]);
    expect(state(db).grants).toContain('agent_bob -> app.teros.filesystem (files-two)');
    expect(state(db).grants).toContain('agent_ada -> app.teros.filesystem (filesystem)');

    for (const [name, agentId, ranIn] of [
      ['filesystem', 'agent_ada', provisioned.appId],
      ['files-two', 'agent_bob', 'app_fs2'],
    ] as const) {
      localCalls = [];
      const replacement = db.collection('apps').docs.find((a) => a.mcaId === FS_APP && a.name === name)!;
      await bridge.executeTool(`${name}_list-roots`, {}, { appId: replacement.appId, agentId, userId: OWNER, workspaceId: WS });
      expect(localCalls.map((c) => [c.toolName, c.context.appId])).toEqual([[`${name}-moved_list-roots`, ranIn]]);
    }
  });

  it('[AASTN-AC-38] an app installed while its MCA is moved gets its replacement at once; one whose app is gone loses it', async () => {
    await moveOn();
    db.collection('apps').docs.push({
      appId: 'app_gh3',
      mcaId: GITHUB,
      ownerId: WS,
      ownerType: 'workspace',
      installedBy: OWNER,
      scope: 'shared',
      name: 'github-3',
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    });
    db.collection('agent_app_access').docs.push({ agentId: 'agent_ada', appId: 'app_gh3', grantedBy: OWNER, grantedAt: NOW });
    await service.reconcileMovedInstallsIn(WS);
    expect(state(db).grants).toContain('agent_ada -> app.mca.github (github-3)');
    expect(appOf(db, 'app_gh3').name).toBe('github-3-moved');

    // The app removed behind the kernel's back: its replacement goes at the next provisioning.
    const twin3 = twinOf(db, 'app_gh3').appId;
    db.collection('apps').docs.splice(db.collection('apps').docs.findIndex((a) => a.appId === 'app_gh3'), 1);
    await provisionAll();
    expect(db.collection('apps').docs.find((a) => a.appId === twin3)).toBeUndefined();
    expect(db.collection('agent_app_access').docs.find((g) => g.appId === twin3)).toBeUndefined();
  });

  describe('AASTN-REQ-24 — swaps that overlap', () => {
    const FS = 'mca.teros.filesystem';
    const FS_APP = relayAppIdOf(FS);
    const INSTALLS = ['app_gh1', 'app_gh2', 'app_wf'];

    function grantEverything() {
      db.collection('mca_catalog').docs.push(
        { mcaId: FS, name: 'Filesystem', status: 'active', availability: { ...manifestOf(FS).availability } },
        { mcaId: FS_APP, name: 'Filesystem', status: 'active', runtime: { transport: 'agent-apps' }, availability: { enabled: true, system: false, hidden: true, multi: true, role: 'user' } },
      );
      for (const agent of db.collection('agents').docs) agent.enabledSystemApps = [FS];
      for (const appId of INSTALLS) {
        for (const agentId of AGENTS) {
          if (!db.collection('agent_app_access').docs.some((g) => g.agentId === agentId && g.appId === appId)) {
            db.collection('agent_app_access').docs.push({ agentId, appId, grantedBy: OWNER, grantedAt: NOW });
          }
        }
      }
    }

    function onNeitherSide(): string[] {
      const apps = db.collection('apps').docs;
      const grants = db.collection('agent_app_access').docs;
      const holds = (agentId: string, ids: string[]) => grants.some((g) => g.agentId === agentId && ids.includes(g.appId));
      const lost: string[] = [];
      for (const agentId of AGENTS) {
        for (const appId of INSTALLS) {
          if (!holds(agentId, [appId, ...apps.filter((a) => a.relayOf === appId).map((a) => a.appId)])) lost.push(`${agentId} ${appId}`);
        }
        if (!holds(agentId, apps.filter((a) => (a.mcaId === FS || a.mcaId === FS_APP) && !a.relayOf).map((a) => a.appId))) {
          lost.push(`${agentId} ${FS}`);
        }
      }
      return lost;
    }

    function interleaved(randomSeed: number, afterWrite: () => void = () => {}) {
      let n = randomSeed;
      const random = () => (n = (n * 1103515245 + 12345) % 2147483648) / 2147483648;
      const yieldSome = async () => {
        for (let i = Math.floor(random() * 6); i > 0; i--) await null;
      };
      const writes = new Set(['insertOne', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'findOneAndUpdate']);
      const racyDb = {
        collection(name: string) {
          const real = db.collection(name) as any;
          return new Proxy(real, {
            get(target, prop: string) {
              const member = target[prop];
              if (typeof member !== 'function') return member;
              if (prop === 'find') {
                return (...args: any[]) => {
                  let order: Json | undefined;
                  const cursor = {
                    sort(spec: Json) {
                      order = spec;
                      return cursor;
                    },
                    async toArray() {
                      await yieldSome();
                      const found = target.find(...args);
                      const rows = await (order ? found.sort(order) : found).toArray();
                      await yieldSome();
                      return rows;
                    },
                  };
                  return cursor;
                };
              }
              return async (...args: any[]) => {
                await yieldSome();
                const result = await member.apply(target, args);
                if (writes.has(prop)) afterWrite();
                await yieldSome();
                return result;
              };
            },
          });
        },
      };
      const racy: McaService = new McaService(racyDb as unknown as Db, {
        featureFlags: featureFlags as never,
        onToolCacheInvalidate: async (agentId: string) => {
          await racy.getAgentApps(agentId, WS);
        },
      });
      const atOnce = async (times = 3) => {
        (racy as any).ensureProvisionedAppsCache.clear();
        await Promise.all(Array.from({ length: times }, () => AGENTS).flat().map((agentId) => racy.getAgentApps(agentId, WS)));
      };
      return { racy, atOnce };
    }

    function snapshot() {
      return {
        apps: structuredClone(db.collection('apps').docs),
        grants: structuredClone(db.collection('agent_app_access').docs),
      };
    }

    function restore(s: ReturnType<typeof snapshot>) {
      db.collection('apps').docs = structuredClone(s.apps);
      db.collection('agent_app_access').docs = structuredClone(s.grants);
    }

    it('[AASTN-AC-45] at no write of overlapping swaps (on, empty, on again) is an agent left with an app on neither side', async () => {
      grantEverything();
      setStationAccess(bridge);
      await provisionAll();
      expect(onNeitherSide()).toEqual([]);
      const seen: string[] = [];
      const { atOnce } = interleaved(7, () => {
        for (const lost of onNeitherSide()) if (!seen.includes(lost)) seen.push(lost);
      });
      flags[LIST] = [...MCAS, FS];
      await atOnce();
      flags[LIST] = [];
      await atOnce();
      flags[LIST] = [...MCAS, FS];
      await atOnce();
      expect(seen).toEqual([]);
      expect(onNeitherSide()).toEqual([]);
      expect(state(db).grants.filter((g) => g.includes('-> mca.'))).toEqual([]);
    });

    it('[AASTN-AC-45] swaps that overlap a change of the list end as one serial swap of the last list', async () => {
      grantEverything();
      setStationAccess(bridge);
      await provisionAll();
      const start = snapshot();
      flags[LIST] = [...MCAS, FS];
      await provisionAll();
      flags[LIST] = [];
      await provisionAll();
      flags[LIST] = [...MCAS, FS];
      await provisionAll();
      const serial = state(db);

      for (const randomSeed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        restore(start);
        const { atOnce } = interleaved(randomSeed);
        flags[LIST] = [...MCAS, FS];
        await atOnce();
        flags[LIST] = [];
        const rollingBack = atOnce();
        for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
        flags[LIST] = [...MCAS, FS];
        await Promise.all([rollingBack, atOnce()]);
        expect({ randomSeed, ...state(db) }).toEqual({ randomSeed, ...serial });
      }
    });

    async function refreshesWhileProvisioning(leftBehind: boolean) {
      const FP = 'mca.teros.file-processor';
      db.collection('mca_catalog').docs.push(
        { mcaId: FS, name: 'Filesystem', status: 'active', availability: { ...manifestOf(FS).availability } },
        { mcaId: FP, name: 'File processor', status: 'active', availability: { ...manifestOf(FP).availability } },
      );
      for (const agent of db.collection('agents').docs) agent.enabledSystemApps = [FS, FP];
      if (leftBehind) {
        db.collection('apps').docs.push({
          appId: 'app_wf_twin',
          mcaId: relayAppIdOf(WEBFETCH),
          ownerId: WS,
          ownerType: 'workspace',
          installedBy: OWNER,
          scope: 'shared',
          name: 'webfetch-moved',
          status: 'active',
          movedFrom: WEBFETCH,
          relayOf: 'app_wf',
          createdAt: NOW,
          updatedAt: NOW,
        });
      }
      setStationAccess(bridge);
      const seen: number[] = [];
      const watched = new McaService(db as unknown as Db, {
        featureFlags: featureFlags as never,
        onToolCacheInvalidate: async (agentId: string) => {
          seen.push(db.collection('agent_app_access').docs.filter((g) => g.agentId === agentId).length);
        },
      });
      await watched.ensureProvisionedApps('agent_ada', WS);
      return seen;
    }

    it('[AASTN-AC-45] with no move and nothing a move left behind, provisioning is as before: each grant refreshes the conversation at once', async () => {
      expect(await refreshesWhileProvisioning(false)).toEqual([3, 4]);
    });

    it('[AASTN-AC-45] with something a move left behind, the swap turn holds the refresh until it ends', async () => {
      expect(await refreshesWhileProvisioning(true)).toEqual([4]);
    });

    it('[AASTN-AC-45] a grant the Station refuses on the side in effect leaves the agent on the side it had; the next provisioning moves it', async () => {
      setStationAccess(bridge);
      const adapter = (bridge as any).adapter;
      const policyOf = adapter.getAgentPolicy;
      let refusing = true;
      adapter.getAgentPolicy = async (appId: string, owner: string, agentId: string) => {
        if (agentId === 'agent_bob' && refusing) throw new Error('Station unreachable');
        return policyOf(appId, owner, agentId);
      };
      flags[LIST] = MCAS;
      await provisionAll();
      expect(state(db).grants).toContain('agent_bob -> mca.github (github-work-moved)');
      refusing = false;
      await provisionAll();
      expect(state(db).grants).toEqual([
        'agent_ada -> app.mca.github (github)',
        'agent_ada -> app.teros.webfetch (webfetch)',
        'agent_bob -> app.mca.github (github-work)',
      ]);
    });
  });
});
