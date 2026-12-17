/**
 * AAHOST-REQ-7 — catalog sync discovers every App a Station serves.
 *
 * Spec: docs/specs/agent-apps/20261127_teros-host.md
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { createServer, type Server } from 'node:http';
import { discoverAll } from '../../src/services/agent-apps/catalog-sync';
import { sessionOpen } from '../../src/services/agent-apps/protocol-client';
import { StationRegistry } from '../../src/services/agent-apps/station-registry';
import { stationCatalogPresentation } from '../../src/services/agent-apps/station-catalog-entry';

const silent = { debug() {}, info() {}, warn() {}, error() {} };

interface FakeApp {
  id: string;
  version: string;
  tools: string[];
  fail?: 'session-error' | 'no-tools' | 'tools-error' | 'http-500' | 'hang' | 'long-error';
  manifest?: Record<string, unknown>;
  files?: Record<string, string>;
}

/**
 * A fake Station: answers `initialize` with its first App, routes
 * `session_open` like the agentapps StationServer (by `appId`, else the first
 * App) and lists the tools of the Session's App. With `catalog: false` it has
 * no `GET /apps`, like a single-App Station.
 */
async function fakeStation(apps: FakeApp[], catalog: boolean, sessionDelayMs = 0) {
  const sessions = new Map<string, FakeApp>();
  const opened: Array<{ installationId: string; appId?: string }> = [];
  const closed: string[] = [];
  let next = 0;
  let hostCapabilities: Record<string, unknown> = {};
  let boundUserId: string | null = null;

  const server: Server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/apps') {
      if (!catalog) return reply(404, { error: 'Not found' });
      return reply(200, { stationId: 'fake', apps: apps.map(({ id, version }) => ({ id, version })) });
    }
    const fileMatch = req.method === 'GET' ? req.url?.match(/^\/apps\/([^/]+)\/(.+)$/) : null;
    if (fileMatch) {
      const app = apps.find((a) => a.id === decodeURIComponent(fileMatch[1]));
      if (fileMatch[2] === 'manifest' && app?.manifest) return reply(200, app.manifest);
      const file = fileMatch[2].startsWith('bundles/') ? app?.files?.[fileMatch[2].slice(8)] : undefined;
      if (file !== undefined) {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        return res.end(file);
      }
      return reply(404, { error: 'Not found' });
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    const base = { id: msg.id, version: '2.0', timestamp: new Date().toISOString() };
    switch (msg.type) {
      case 'initialize':
        hostCapabilities = msg.capabilities ?? {};
        boundUserId = null;
        return reply(200, {
          ...base,
          type: 'initialized',
          negotiatedVersion: '2.0',
          app: { id: apps[0].id, version: apps[0].version },
        });
      case 'session_open': {
        opened.push({ installationId: msg.installationId, appId: msg.appId });
        const app = apps.find((a) => a.id === msg.appId) ?? apps[0];
        if (app === apps[0] && hostCapabilities.multiUser !== true) {
          if (boundUserId !== null && boundUserId !== msg.tenant?.userId) {
            return reply(200, {
              ...base,
              type: 'error',
              error: {
                code: 'NOT_SUPPORTED',
                message: `This Host declared no multiUser support and is bound to another user; session_open as ${msg.tenant?.userId} rejected`,
              },
            });
          }
          boundUserId = msg.tenant?.userId ?? null;
        }
        if (app.fail === 'hang') return;
        if (sessionDelayMs) await new Promise((r) => setTimeout(r, sessionDelayMs));
        if (app.fail === 'long-error') {
          return reply(200, { ...base, type: 'error', error: { code: 'APP_CRASHED', message: 'x'.repeat(5000) } });
        }
        if (app.fail === 'session-error') {
          return reply(200, { ...base, type: 'error', error: { code: 'APP_CRASHED', message: `${app.id} crashed` } });
        }
        if (app.fail === 'http-500') return reply(500, 'boom');
        const sessionId = `s${++next}`;
        sessions.set(sessionId, app);
        return reply(200, { ...base, type: 'session_opened', sessionId });
      }
      case 'list_tools': {
        const app = sessions.get(msg.sessionId);
        if (app?.fail === 'no-tools') return reply(200, { ...base, type: 'tools', sessionId: msg.sessionId });
        if (app?.fail === 'tools-error') {
          return reply(200, { ...base, type: 'error', error: { code: 'NOT_READY', message: 'not ready' } });
        }
        return reply(200, {
          ...base,
          type: 'tools',
          sessionId: msg.sessionId,
          tools: (app?.tools ?? []).map((name) => ({ name, description: name, parameters: {} })),
        });
      }
      case 'session_close':
        closed.push(msg.sessionId);
        return reply(200, { ...base, type: 'session_closed', sessionId: msg.sessionId });
      default:
        return reply(400, { error: `unexpected ${msg.type}` });
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, url: `http://127.0.0.1:${port}`, opened, closed };
}

function registryFor(url: string) {
  return new StationRegistry({
    stations: [{ id: 'default', url }],
    host: { name: 'teros', version: 'test' },
    capabilities: { directConnection: false },
    logger: silent,
  } as any);
}

describe('AAHOST — catalog sync discovers every App a Station serves', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  it('[AAHOST-AC-11] a Station that serves two Apps: both are discovered, each with its own tools', async () => {
    const station = await fakeStation(
      [
        { id: 'app.hello', version: '1.0.2', tools: ['greet', 'countdown'] },
        { id: 'app.company-os', version: '1.0.0', tools: ['get-org-chart'] },
      ],
      true,
    );
    server = station.server;

    const { discovered, errors } = await discoverAll({ registry: registryFor(station.url), logger: silent });

    expect(errors).toEqual([]);
    const byId = Object.fromEntries(discovered.map((a) => [a.appId, a]));
    expect(Object.keys(byId).sort()).toEqual(['app.company-os', 'app.hello']);
    expect(byId['app.hello'].tools.map((t) => t.name)).toEqual(['greet', 'countdown']);
    expect(byId['app.company-os'].tools.map((t) => t.name)).toEqual(['get-org-chart']);
    expect(byId['app.company-os'].version).toBe('1.0.0');
    expect(byId['app.company-os'].name).toBe('company-os');
    // Each temporary Session names its App and keeps a catalog-sync installation.
    expect(station.opened).toEqual([
      { installationId: 'catalog-sync-app.hello', appId: 'app.hello' },
      { installationId: 'catalog-sync-app.company-os', appId: 'app.company-os' },
    ]);
    expect(station.closed).toHaveLength(2);
  });

  it('[AAHOST-REQ-7] catalog sync declares a multi-user Host, so it never binds the first App to the system user', async () => {
    const station = await fakeStation(
      [
        { id: 'app.company-os', version: '1.4.8', tools: ['get-org-chart'] },
        { id: 'app.teros.datetime', version: '1.0.0', tools: ['now'] },
      ],
      true,
    );
    server = station.server;

    const { errors } = await discoverAll({ registry: registryFor(station.url), logger: silent });
    expect(errors).toEqual([]);

    const owner = await sessionOpen(
      station.url,
      'inst_company_os',
      { userId: 'user_owner', workspaceId: 'work_owner' },
      undefined,
      { timeoutMs: 2_000 },
      silent,
      undefined,
      'app.company-os',
    );
    expect(owner).toMatchObject({ type: 'session_opened' });
  });

  it('[AAHOST-AC-11] a Station with no GET /apps: the App initialize names is discovered', async () => {
    const station = await fakeStation([{ id: 'app.hello', version: '1.0.2', tools: ['greet'] }], false);
    server = station.server;

    const { discovered, errors } = await discoverAll({ registry: registryFor(station.url), logger: silent });

    expect(errors).toEqual([]);
    expect(discovered.map((a) => [a.appId, a.version, a.tools.map((t) => t.name)])).toEqual([
      ['app.hello', '1.0.2', ['greet']],
    ]);
  });

  it.each([
    ['session-error', /session_open failed: app.company-os crashed/],
    ['http-500', /Station responded 500/],
    ['no-tools', /without a tools list/],
    ['tools-error', /list_tools failed: not ready/],
  ] as const)(
    'one App fails (%s): the healthy App is kept and the failed one is an error, so discovery is incomplete',
    async (fail, message) => {
      const station = await fakeStation(
        [
          { id: 'app.hello', version: '1.0.2', tools: ['greet'] },
          { id: 'app.company-os', version: '1.0.0', tools: ['get-org-chart'], fail },
        ],
        true,
      );
      server = station.server;

      const { discovered, errors } = await discoverAll({ registry: registryFor(station.url), logger: silent });

      expect(discovered.map((a) => [a.appId, a.tools.map((t) => t.name)])).toEqual([['app.hello', ['greet']]]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ stationId: 'default', appId: 'app.company-os' });
      expect(errors[0].error).toMatch(message);
    },
  );

  it('a Station that does not answer initialize is an error with nothing discovered', async () => {
    const station = await fakeStation([{ id: 'app.hello', version: '1.0.2', tools: ['greet'] }], true);
    server = station.server;
    const url = station.url;
    station.server.close();
    server = undefined;

    const { discovered, errors } = await discoverAll({ registry: registryFor(url), logger: silent });

    expect(discovered).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0].stationId).toBe('default');
    expect(errors[0].appId).toBeUndefined();
  });

  it('a Station that stops answering after GET /apps costs one timeout, not one per App, and keeps what it answered', async () => {
    const apps: FakeApp[] = [
      { id: 'app.hello', version: '1.0.2', tools: ['greet'] },
      ...Array.from({ length: 10 }, (_, i) => ({ id: `app.hung${i}`, version: '1.0.0', tools: ['t'], fail: 'hang' as const })),
    ];
    const station = await fakeStation(apps, true);
    server = station.server;

    const started = Date.now();
    const { discovered, errors } = await discoverAll({
      registry: registryFor(station.url),
      logger: silent,
      perStationTimeoutMs: 200,
    });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(1_000);
    expect(discovered.map((a) => a.appId)).toEqual(['app.hello']);
    expect(errors.map((e) => e.appId)).toEqual(apps.slice(1).map((a) => a.id));
    expect(errors[0].error).toMatch(/timed out/i);
    expect(errors.slice(1).every((e) => e.error.startsWith('not attempted: Station stopped answering'))).toBe(true);
  });

  it('a slow Station is bounded by the Station deadline and the Apps it reached are kept', async () => {
    const apps: FakeApp[] = Array.from({ length: 20 }, (_, i) => ({ id: `app.slow${i}`, version: '1.0.0', tools: ['t'] }));
    const station = await fakeStation(apps, true, 50);
    server = station.server;

    const started = Date.now();
    const { discovered, errors } = await discoverAll({
      registry: registryFor(station.url),
      logger: silent,
      perStationTimeoutMs: 1_000,
      perStationDeadlineMs: 300,
    });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(900);
    expect(discovered.length).toBeGreaterThan(0);
    expect(discovered.length + errors.length).toBe(20);
    expect(errors.at(-1)?.error).toMatch(/deadline of 300ms passed/);
  });

  it('a long Station error text is cut before it is logged or returned', async () => {
    const station = await fakeStation(
      [
        { id: 'app.hello', version: '1.0.2', tools: ['greet'] },
        { id: 'app.company-os', version: '1.0.0', tools: ['get-org-chart'], fail: 'long-error' },
      ],
      true,
    );
    server = station.server;
    const logged: string[] = [];
    const logger = { ...silent, warn: (_m: string, meta?: any) => void logged.push(String(meta?.error)) };

    const { errors } = await discoverAll({ registry: registryFor(station.url), logger });

    expect(errors).toHaveLength(1);
    expect(errors[0].error.length).toBeLessThanOrEqual(340);
    expect(logged.every((m) => m.length <= 340)).toBe(true);
  });

  it('the catalog shows what the App manifest says: name, description, tagline, category, keywords and its SVG icon', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor"><path d="M0 0h256v256H0z"/></svg>';
    const station = await fakeStation(
      [
        {
          id: 'app.company-os',
          version: '1.4.8',
          tools: ['get-org-chart'],
          manifest: {
            id: 'app.company-os',
            version: '1.4.8',
            name: 'Company OS',
            description: 'Company operating system.',
            tagline: 'Run a company',
            category: 'productivity',
            keywords: ['company', 'okr'],
            logo: 'assets/logo.svg',
          },
          files: { 'assets/logo.svg': svg },
        },
        { id: 'app.hello', version: '1.0.2', tools: ['greet'] },
      ],
      true,
    );
    server = station.server;

    const { discovered, errors } = await discoverAll({ registry: registryFor(station.url), logger: silent });

    expect(errors).toEqual([]);
    const byId = Object.fromEntries(discovered.map((a) => [a.appId, a]));
    expect(byId['app.company-os'].presentation).toEqual({
      name: 'Company OS',
      description: 'Company operating system.',
      tagline: 'Run a company',
      category: 'productivity',
      keywords: ['company', 'okr'],
      icon: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    });
    expect(byId['app.hello'].presentation).toBeUndefined();
  });
});

describe('Station Apps in mca_catalog', () => {
  const base = {
    appId: 'app.company-os',
    name: 'company-os',
    version: '1.4.8',
    tools: [],
    stationId: 'default',
    stationUrl: 'http://station',
  };

  it('carries the manifest presentation into the catalog entry', () => {
    expect(
      stationCatalogPresentation({
        ...base,
        presentation: {
          name: 'Company OS',
          description: 'Company operating system.',
          tagline: 'Run a company',
          category: 'productivity',
          keywords: ['company'],
          icon: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        },
      }),
    ).toEqual({
      name: 'Company OS',
      description: 'Company operating system.',
      category: 'productivity',
      version: '1.4.8',
      tagline: 'Run a company',
      keywords: ['company'],
      icon: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
  });

  it('falls back to the App id name and files an unknown category under other', () => {
    expect(stationCatalogPresentation(base)).toEqual({
      name: 'company-os',
      description: 'Agent App: company-os',
      category: 'other',
      version: '1.4.8',
      icon: expect.stringContaining('/agent-apps/app.company-os.svg'),
    });
    expect(stationCatalogPresentation({ ...base, presentation: { category: 'samples' } }).category).toBe('other');
  });
});
