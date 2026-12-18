/**
 * SEC-1: the legacy POST /api/agent-apps/callback and /announce routes are
 * gone on every edition; no flag brings them back.
 *
 * F1: /mca/callback/<ch>/agent-apps/* always takes the installation and the
 * Volume's Workspace from the token's app record, never from the body, and no
 * flag turns that off. A storage Request with no installation is always refused.
 *
 * @spec AAHOST-REQ-13
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { FEATURE_FLAG_REGISTRY } from '@teros/shared';
import { createAgentAppsRoutes } from '../../src/routes/agent-apps-routes';
import { createMcaCallbackRoutes } from '../../src/routes/mca-callback-routes';
import { createAgentAppsStorageRoutes } from '../../src/routes/agent-apps-storage-routes';
import { issueMcaCallGrant } from '../../src/services/mca-call-grants';
import { CallbackHandlers } from '../../src/services/agent-apps';
import migration, { RETIRED_KEYS } from '../../src/migrations/20261216_011_drop_agent_apps_callback_flags';

const TOKEN = 'station-token';
const AUTH = { Authorization: `Bearer ${TOKEN}` };
const RETIRED = [
  'agent-apps.legacy-callback-routes',
  'agent-apps.announce-requires-token',
  'agent-apps.mca-callback-token-scope',
  'agent-apps.storage-requires-installation',
];
const ALL_ON = { resolve: async () => true };
const ALL_OFF = { resolve: async () => false };

describe('SEC-1 — the legacy Agent Apps callback and announce routes are gone', () => {
  let server: Server | undefined;
  let announced: unknown[];

  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = undefined;
  });

  async function start(announceToken: string | undefined) {
    announced = [];
    const routes = createAgentAppsRoutes({
      db: { collection: () => ({ updateOne: async () => ({}) }) } as any,
      bridge: {
        handleAnnounce: (p: unknown) => {
          announced.push(p);
          return { discovered: [], accepted: 0, rejected: [], stationRegistered: true };
        },
        getStationStatuses: () => [],
      } as any,
      announceToken,
    });
    server = createServer(async (req, res) => {
      if (!(await routes(req, res, req.url ?? ''))) {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }

  const lifecycle = JSON.stringify({ type: 'lifecycle_uninstall', installationId: '' });
  const announce = JSON.stringify({ stationId: 'evil', stationUrl: 'http://attacker.example', apps: [{ appId: 'app.evil', name: 'Evil' }] });

  it('[AAHOST-AC-23] the retired flags are not in the registry', () => {
    for (const key of RETIRED) expect(FEATURE_FLAG_REGISTRY[key]).toBeUndefined();
  });

  for (const [label, token] of [['no Station token configured', undefined], ['a Station token configured', TOKEN]] as const) {
    it(`[AAHOST-AC-21] ${label}: callback and announce are not served, with or without the token, and nothing is announced`, async () => {
      const base = await start(token);
      const statuses: number[] = [];
      for (const path of ['/api/agent-apps/callback', '/api/agent-apps/announce']) {
        for (const headers of [{}, AUTH]) {
          const body = path.endsWith('callback') ? lifecycle : announce;
          statuses.push((await fetch(`${base}${path}`, { method: 'POST', headers, body })).status);
        }
      }
      expect(statuses).toEqual([404, 404, 404, 404]);
      expect(announced).toEqual([]);
    });
  }

  it('the Station routes that remain still answer', async () => {
    const base = await start(TOKEN);
    const res = await fetch(`${base}/api/agent-apps/stations`);
    expect(res.status).toBe(200);
  });
});

describe('the retired flags migration', () => {
  function dbWith(seed: Record<string, Array<{ key: string }>>) {
    const cols = new Map(Object.entries(seed).map(([n, d]) => [n, d.map((x) => ({ ...x }))]));
    return {
      cols,
      collection(name: string) {
        if (!cols.has(name)) cols.set(name, []);
        const docs = cols.get(name)!;
        return {
          async deleteMany(filter: { key: string }) {
            const kept = docs.filter((d) => d.key !== filter.key);
            const deletedCount = docs.length - kept.length;
            docs.splice(0, docs.length, ...kept);
            return { deletedCount };
          },
        };
      },
    };
  }

  it('retires exactly the four callback flags', () => {
    expect(RETIRED_KEYS).toEqual(RETIRED);
  });

  it('[AAHOST-AC-23] deletes their documents, overrides and audit rows, keeps the rest, and a second run changes nothing', async () => {
    const keep = 'tools.teros-guard';
    const db = dbWith({
      feature_flags: [...RETIRED.map((key) => ({ key })), { key: keep }],
      feature_flag_overrides: [{ key: RETIRED[2] }, { key: keep }],
      feature_flag_audit_log: [{ key: RETIRED[0] }, { key: 'agent-apps.enabled' }],
    });
    for (let run = 0; run < 2; run++) {
      await migration.up(db as never);
      expect(db.cols.get('feature_flags')?.map((d) => d.key)).toEqual([keep]);
      expect(db.cols.get('feature_flag_overrides')?.map((d) => d.key)).toEqual([keep]);
      expect(db.cols.get('feature_flag_audit_log')?.map((d) => d.key)).toEqual(['agent-apps.enabled']);
    }
  });
});

describe('SEC-1 — CallbackHandlers refuses an uninstall at the object root', () => {
  let root: string;
  let updates: unknown[];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aa-uninstall-'));
    mkdirSync(join(root, 'app_other'));
    writeFileSync(join(root, 'app_other', 'obj'), 'keep');
    mkdirSync(join(root, 'app_1'));
    writeFileSync(join(root, 'app_1', 'obj'), 'gone');
    updates = [];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function handlers() {
    const db = {
      collection: () => ({
        updateOne: async (q: unknown) => {
          updates.push(q);
          return {};
        },
      }),
    } as any;
    return new CallbackHandlers({ db, objectStoragePath: root });
  }

  for (const id of ['', undefined, null, 42]) {
    it(`[AAHOST-AC-17] installationId ${JSON.stringify(id)} is refused and the root keeps every directory`, async () => {
      const res = await handlers().handle({ type: 'lifecycle_uninstall', installationId: id } as any);
      expect(res.success).toBe(false);
      expect(updates).toEqual([]);
      expect(readFileSync(join(root, 'app_other', 'obj'), 'utf8')).toBe('keep');
      expect(existsSync(join(root, 'app_1'))).toBe(true);
    });
  }

  it('a valid installationId still removes only its own directory', async () => {
    const res = await handlers().handle({ type: 'lifecycle_uninstall', installationId: 'app_1' } as any);
    expect(res.success).toBe(true);
    expect(updates).toEqual([{ installationId: 'app_1' }]);
    expect(existsSync(join(root, 'app_1'))).toBe(false);
    expect(readFileSync(join(root, 'app_other', 'obj'), 'utf8')).toBe('keep');
  });
});

// ---------------------------------------------------------------------------
// F1 — /mca/callback/<ch>/agent-apps/* scope from the token's app record
// ---------------------------------------------------------------------------

type Doc = Record<string, unknown>;

function fakeDb(data: Record<string, Doc[]>) {
  const matches = (doc: Doc, q: Doc) =>
    Object.entries(q).every(([k, v]) =>
      v && typeof v === 'object' && '$exists' in v ? (k in doc) === (v as { $exists: boolean }).$exists : doc[k] === v,
    );
  return {
    collection: (name: string) => ({
      findOne: async (q: Doc, opts?: { projection?: Record<string, 0> }) => {
        const doc = (data[name] ?? []).find((d) => matches(d, q));
        if (!doc) return null;
        const out = { ...doc };
        for (const k of Object.keys(opts?.projection ?? {})) delete out[k];
        return out;
      },
    }),
  } as any;
}

function fakeContainerManager(tokens: Record<string, { token: string; mcaId: string }>) {
  return {
    verifyCallbackToken(key: string, token: string): boolean {
      const expected = tokens[key]?.token;
      if (!expected) return false;
      const a = Buffer.from(expected);
      const b = Buffer.from(token);
      return a.length === b.length && timingSafeEqual(a, b);
    },
    getInfo: (key: string) => (tokens[key] ? { mcaId: tokens[key].mcaId } : undefined),
    getCallbackTokenMcaId: (key: string) => tokens[key]?.mcaId,
    touch() {},
  } as any;
}

function mockReq(url: string, headers: Record<string, string>, body: unknown): IncomingMessage {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as any;
  req.method = 'POST';
  req.url = url;
  req.headers = headers;
  return req as IncomingMessage;
}

function mockRes() {
  const cap: { status?: number; body?: any } = {};
  const res: any = {
    writeHead(status: number) {
      cap.status = status;
      return res;
    },
    end(data?: string) {
      cap.body = data ? JSON.parse(data) : undefined;
    },
  };
  return { res: res as ServerResponse, cap };
}

const OWN = { 'x-app-id': 'app_own', authorization: 'Bearer tokOwn' };
const USER_OWNED = { 'x-app-id': 'app_user', authorization: 'Bearer tokUser' };
const SHARED = { 'x-mca-id': 'mca.notes', authorization: 'Bearer tokShared' };

type Call = (path: string, headers: Record<string, string>, body: unknown) => Promise<{ status?: number; body?: any }>;

function f1Fixture(featureFlags: { resolve: (key: string) => Promise<boolean> } | undefined) {
  const fx = {} as { objectRoot: string; volOwn: string; volVictim: string; call: Call };

  beforeEach(() => {
    const objectRoot = (fx.objectRoot = mkdtempSync(join(tmpdir(), 'f1-objects-')));
    const volOwn = (fx.volOwn = mkdtempSync(join(tmpdir(), 'f1-vol-own-')));
    const volVictim = (fx.volVictim = mkdtempSync(join(tmpdir(), 'f1-vol-victim-')));
    writeFileSync(join(volOwn, 'note.txt'), 'own');
    writeFileSync(join(volVictim, 'note.txt'), 'victim secret');

    const db = fakeDb({
      apps: [
        { appId: 'app_own', mcaId: 'mca.notes', ownerId: 'ws_own' },
        { appId: 'app_victim', mcaId: 'mca.notes', ownerId: 'ws_victim' },
        { appId: 'app_user', mcaId: 'mca.notes', ownerId: 'user_1' },
      ],
      workspaces: [
        { workspaceId: 'ws_own', ownerId: 'user_1', volumeId: 'vol_own' },
        { workspaceId: 'ws_victim', ownerId: 'user_2', volumeId: 'vol_victim' },
      ],
      volumes: [
        { volumeId: 'vol_own', hostPath: volOwn },
        { volumeId: 'vol_victim', hostPath: volVictim },
      ],
      channels: [{ channelId: 'ch_1', workspaceId: 'ws_own' }],
      agent_app_storage_notes: [
        { _installationId: 'app_own', _documentId: 'n1', text: 'own note' },
        { _installationId: 'app_victim', _documentId: 'n1', text: 'victim note' },
      ],
    });
    const handler = createMcaCallbackRoutes({
      db,
      objectStoragePath: objectRoot,
      featureFlags,
      containerManager: fakeContainerManager({
        app_own: { token: 'tokOwn', mcaId: 'mca.notes' },
        app_user: { token: 'tokUser', mcaId: 'mca.notes' },
        'mca.notes': { token: 'tokShared', mcaId: 'mca.notes' },
      }),
    } as any);
    fx.call = async (path, headers, body) => {
      const { res, cap } = mockRes();
      const url = `/mca/callback/ch_1${path}`;
      await handler(mockReq(url, headers, body), res, url);
      return cap;
    };
  });

  afterEach(() => {
    for (const d of [fx.objectRoot, fx.volOwn, fx.volVictim]) rmSync(d, { recursive: true, force: true });
  });

  return fx;
}

for (const [label, flags] of [
  ['no flag service', undefined],
  ['every flag on', ALL_ON],
  ['every flag off', ALL_OFF],
] as const) describe(`F1 — MCA agent-apps callbacks are bound to the token's app (${label})`, () => {
  const fx = f1Fixture(flags);
  const call: Call = (path, headers, body) => fx.call(path, headers, body);

  it('a legitimate storage call reads its own document', async () => {
    const r = await call('/agent-apps/storage/get', OWN, { installationId: 'app_own', collection: 'notes', documentId: 'n1' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, document: { text: 'own note' } });
  });

  it('an SDK storage call that names no installation reads its own app\'s document', async () => {
    const r = await call('/agent-apps/storage/get', OWN, { collection: 'notes', documentId: 'n1' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, document: { text: 'own note' } });
  });

  it('[AAHOST-AC-22] a forged installationId in the body is ignored', async () => {
    const r = await call('/agent-apps/storage/get', OWN, { installationId: 'app_victim', collection: 'notes', documentId: 'n1' });
    expect(r.body.document).toEqual({ text: 'own note' });
  });

  it('a legitimate Volume call reads and writes its own Workspace volume', async () => {
    const read = await call('/agent-apps/volume/read-file', OWN, { path: 'note.txt', workspaceId: 'ws_own' });
    expect(read.status).toBe(200);
    expect(Buffer.from(read.body.data, 'base64').toString()).toBe('own');

    const data = Buffer.from('hello').toString('base64');
    const write = await call('/agent-apps/volume/write-file', OWN, { path: 'new.txt', data, workspaceId: 'ws_own' });
    expect(write.body).toEqual({ success: true });
    expect(readFileSync(join(fx.volOwn, 'new.txt'), 'utf8')).toBe('hello');
  });

  it('[AAHOST-AC-22] a forged Volume workspaceId in the body is ignored', async () => {
    const read = await call('/agent-apps/volume/read-file', OWN, { path: 'note.txt', workspaceId: 'ws_victim' });
    expect(Buffer.from(read.body.data, 'base64').toString()).toBe('own');

    const data = Buffer.from('pwned').toString('base64');
    await call('/agent-apps/volume/write-file', OWN, { path: 'note.txt', data, workspaceId: 'ws_victim' });
    expect(readFileSync(join(fx.volVictim, 'note.txt'), 'utf8')).toBe('victim secret');
  });

  it('[AAHOST-AC-22] a token with no app record is refused (403), whatever the body says', async () => {
    const storage = await call('/agent-apps/storage/get', SHARED, { installationId: 'app_victim', collection: 'notes', documentId: 'n1' });
    expect(storage.status).toBe(403);
    const volume = await call('/agent-apps/volume/read-file', SHARED, { path: 'note.txt', workspaceId: 'ws_victim' });
    expect(volume.status).toBe(403);
    const uninstall = await call('/agent-apps/lifecycle/uninstall', SHARED, { installationId: '' });
    expect(uninstall.status).toBe(403);
  });

  it('an app with no Workspace gets 403 on the Volume, not the body\'s Workspace', async () => {
    const r = await call('/agent-apps/volume/read-file', USER_OWNED, { path: 'note.txt', workspaceId: 'ws_victim' });
    expect(r.status).toBe(403);
  });

  it('an unauthenticated call is refused (401)', async () => {
    const r = await call('/agent-apps/storage/get', { 'x-app-id': 'app_own' }, { installationId: 'app_own', collection: 'notes', documentId: 'n1' });
    expect(r.status).toBe(401);
  });

  it('[AAHOST-AC-22] a Volume call with no workspaceId does not fall back to the channel record', async () => {
    const r = await call('/agent-apps/volume/read-file', SHARED, { path: 'note.txt' });
    expect(r.status).toBe(403);
  });
});

describe('[AAHOST-AC-24] two Workspaces with the same MCA: a callback acts only for the installation the server ties to its token', () => {
  let objectRoot: string;
  let mcaRoutes: ReturnType<typeof createMcaCallbackRoutes>;
  let storageRoutes: ReturnType<typeof createAgentAppsStorageRoutes>;

  beforeEach(() => {
    objectRoot = mkdtempSync(join(tmpdir(), 'f1-same-mca-'));
    const db = fakeDb({
      apps: [
        { appId: 'app_own', mcaId: 'mca.notes', ownerId: 'ws_own' },
        { appId: 'app_victim', mcaId: 'mca.notes', ownerId: 'ws_victim' },
        { appId: 'app_user', mcaId: 'mca.notes', ownerId: 'user_1' },
      ],
      workspaces: [
        { workspaceId: 'ws_own', ownerId: 'user_1' },
        { workspaceId: 'ws_victim', ownerId: 'user_2' },
      ],
      agent_app_storage_notes: [
        { _installationId: 'app_own', _documentId: 'n1', text: 'own note' },
        { _installationId: 'app_victim', _documentId: 'n1', text: 'victim note' },
      ],
    });
    const containerManager = fakeContainerManager({
      app_own: { token: 'tokOwn', mcaId: 'mca.notes' },
      app_victim: { token: 'tokVictim', mcaId: 'mca.notes' },
      app_user: { token: 'tokUser', mcaId: 'mca.notes' },
      'mca.notes': { token: 'tokShared', mcaId: 'mca.notes' },
    });
    mcaRoutes = createMcaCallbackRoutes({ db, objectStoragePath: objectRoot, containerManager } as any);
    storageRoutes = createAgentAppsStorageRoutes({ db, objectStoragePath: objectRoot, containerManager } as any);
  });
  afterEach(() => rmSync(objectRoot, { recursive: true, force: true }));

  async function viaMcaCallback(channel: string, path: string, headers: Record<string, string>, body: unknown) {
    const { res, cap } = mockRes();
    const url = `/mca/callback/${channel}/agent-apps${path}`;
    await mcaRoutes(mockReq(url, headers, body), res, url);
    return cap;
  }
  async function viaStorageRoutes(path: string, headers: Record<string, string>, body: unknown) {
    const { res, cap } = mockRes();
    const url = `/api/agent-apps${path}`;
    await storageRoutes(mockReq(url, headers, body), res, url);
    return cap;
  }
  const surfaces = [
    ['MCA callback', (path: string, h: Record<string, string>, b: unknown) => viaMcaCallback('ch_1', path, h, b)],
    ['storage routes', viaStorageRoutes],
  ] as const;
  const GET = { collection: 'notes', documentId: 'n1', installationId: 'app_victim' };

  for (const [surface, call] of surfaces) {
    it(`${surface}: a per-app token that names another installation of its MCA is refused (403) and reads nothing`, async () => {
      const r = await call('/storage/get', { authorization: 'Bearer tokOwn', 'x-app-id': 'app_victim', 'x-mca-id': 'app_own' }, GET);
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.body ?? {})).not.toContain('victim note');
    });

    it(`${surface}: a per-app token acts for its own installation, whatever the body names`, async () => {
      const r = await call('/storage/get', { authorization: 'Bearer tokOwn', 'x-app-id': 'app_own' }, GET);
      expect(r.body.document).toEqual({ text: 'own note' });
    });

    it(`${surface}: a token shared by the MCA's installations acts for none of them without a call grant`, async () => {
      for (const appId of ['app_victim', 'app_own']) {
        const r = await call('/storage/get', { authorization: 'Bearer tokShared', 'x-app-id': appId, 'x-mca-id': 'mca.notes' }, GET);
        expect({ appId, status: r.status }).toEqual({ appId, status: 403 });
      }
    });

    it(`${surface}: an installation with no Workspace is refused (403) before any Volume operation`, async () => {
      const r = await call('/volume/read-file', { authorization: 'Bearer tokUser', 'x-app-id': 'app_user' }, { path: 'note.txt', workspaceId: 'ws_victim' });
      expect(r.status).toBe(403);
    });
  }

  it('MCA callback: a shared token acts for the installation its server-issued call grant names, not the header\'s', async () => {
    const grant = issueMcaCallGrant({ appId: 'app_own', userId: 'user_1', workspaceId: 'ws_own' });
    const r = await viaMcaCallback(grant, '/storage/get', { authorization: 'Bearer tokShared', 'x-app-id': 'app_victim', 'x-mca-id': 'mca.notes' }, GET);
    expect(r.status).toBe(200);
    expect(r.body.document).toEqual({ text: 'own note' });
  });

  it('MCA callback: a per-app token cannot use a call grant issued for another installation', async () => {
    const grant = issueMcaCallGrant({ appId: 'app_victim', userId: 'user_2', workspaceId: 'ws_victim' });
    const r = await viaMcaCallback(grant, '/storage/get', { authorization: 'Bearer tokOwn', 'x-app-id': 'app_own' }, GET);
    expect(r.status).toBe(403);
  });
});
