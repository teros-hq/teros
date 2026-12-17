import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { derivedStationToken } from '@teros/shared';
import { systemMasterKey } from '../../src/config';

describe('the backend finds the master key the Station token is derived from', () => {
  it('reads masterKey from <secrets>/system/encryption.json, and nothing when the file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'station-token-'));
    try {
      expect(systemMasterKey(dir)).toBeUndefined();
      mkdirSync(join(dir, 'system'));
      writeFileSync(join(dir, 'system', 'encryption.json'), JSON.stringify({ masterKey: 'c'.repeat(64) }));
      expect(systemMasterKey(dir)).toBe('c'.repeat(64));
      expect(derivedStationToken(systemMasterKey(dir) as string)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the backend config and the Station process derive the token with the same function', () => {
    const config = readFileSync(join(import.meta.dir, '../../src/config.ts'), 'utf8');
    const station = readFileSync(join(import.meta.dir, '../../../agent-apps-station/src/main.ts'), 'utf8');
    expect(config).toContain('localStationToken: stationToken(process.env, systemMasterKey(');
    expect(station).toContain("[STATION_TOKEN_ENV]: stationToken(process.env, systemSecret('encryption')?.masterKey)");
  });
});

import { createServer } from 'node:http';
import { AgentAppsBridge, configuredStations } from '../../src/services/agent-apps-bridge';
import { stationDatabaseProblem } from '../../src/services/agent-apps-bindings';

async function recordingStation() {
  const seen: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  return { seen, port, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function discoverWith(stations: ReturnType<typeof configuredStations>) {
  const bridge = new AgentAppsBridge({ collection: () => ({}) } as never, {
    stations,
    featureFlags: { resolve: async () => false },
  });
  await bridge.discoverApps().catch(() => undefined);
  await (bridge as any).adapter.shutdown();
}

describe('the derived Station credential goes to the bundled Station only', () => {
  const LOCAL = 'l'.repeat(64);

  it('the bundled default Station gets it; a default Station elsewhere gets only an explicit token', () => {
    expect(configuredStations({ stations: {}, defaultStationUrl: 'http://station:10031', localStationToken: LOCAL })[0].token).toBe(LOCAL);
    expect(configuredStations({ stations: {}, defaultStationUrl: 'https://remote.example', localStationToken: LOCAL })[0].token).toBeUndefined();
    expect(
      configuredStations({ stations: {}, defaultStationUrl: 'https://remote.example', stationToken: 'explicit', localStationToken: LOCAL })[0].token,
    ).toBe('explicit');
  });

  it('a station of AGENT_APPS_STATIONS gets its own token or none, and may not reuse the local one', () => {
    const [own, none] = configuredStations({
      stations: { a: { url: 'http://a:1', token: 'a-token' }, b: { url: 'http://b:1' } },
      localStationToken: LOCAL,
    });
    expect(own.token).toBe('a-token');
    expect(none.token).toBeUndefined();
    expect(() => configuredStations({ stations: { a: { url: 'http://a:1', token: LOCAL } }, localStationToken: LOCAL })).toThrow(
      'needs a token of its own',
    );
  });

  it('[AASTN-AC-49] on the wire: a second endpoint receives no local credential, the bundled one does', { timeout: 60_000 }, async () => {
    const other = await recordingStation();
    const bundled = await recordingStation();
    try {
      await discoverWith(configuredStations({ stations: { other: { url: `http://127.0.0.1:${other.port}` } }, localStationToken: LOCAL }));
      await discoverWith(configuredStations({ stations: {}, defaultStationUrl: `http://127.0.0.1:${bundled.port}`, localStationToken: LOCAL }));
      expect(other.seen.length).toBeGreaterThan(0);
      expect(other.seen.every((h) => h === undefined)).toBe(true);
      expect(bundled.seen.length).toBeGreaterThan(0);
      expect(bundled.seen.some((h) => h?.includes(LOCAL))).toBe(true);
    } finally {
      await other.close();
      await bundled.close();
    }
  });

  it('the backend accepts the local credential from a Station, and sends no global token', () => {
    const bootstrap = readFileSync(join(import.meta.dir, '../../src/bootstrap/server-bootstrap.ts'), 'utf8');
    const setup = readFileSync(join(import.meta.dir, '../../src/bootstrap/container-setup.ts'), 'utf8');
    expect(bootstrap).toContain('announceToken: config.agentApps.localStationToken,');
    expect(setup).not.toContain('globalToken:');
  });
});

describe('Teros says when it cannot write the Station database', () => {
  const dbWith = (updateOne: () => Promise<unknown>) =>
    ({ client: { db: () => ({ collection: () => ({ updateOne }) }) } }) as any;

  it('says nothing when the write goes through, or when there is no Station database', async () => {
    expect(await stationDatabaseProblem(dbWith(async () => ({})), 'agentapps')).toBeUndefined();
    expect(await stationDatabaseProblem(dbWith(async () => { throw new Error('x'); }), undefined)).toBeUndefined();
  });

  it('names the database and the remedy when Mongo refuses', async () => {
    const problem = await stationDatabaseProblem(
      dbWith(async () => { throw new Error('not authorized on agentapps to execute command'); }),
      'agentapps',
    );
    expect(problem).toContain('"agentapps"');
    expect(problem).toContain('not authorized');
    expect(problem).toContain('scripts/security/mongo-create-users.sh');
  });

  it('the backend checks at boot and the Station refuses to start without it', () => {
    expect(readFileSync(join(import.meta.dir, '../../src/bootstrap/server-bootstrap.ts'), 'utf8')).toContain('await stationDatabaseProblem(db, config.agentApps.stationDatabase)');
    const main = readFileSync(join(import.meta.dir, '../../../agent-apps-station/src/main.ts'), 'utf8');
    expect(main).toContain('await canWrite(client, config.stationDatabase ?? name)');
  });
});

describe('the bridge says which Station apps answered discovery with tools', () => {
  it('lists the apps with tools, sorted, and leaves out an app that listed none', () => {
    const bridge = new AgentAppsBridge({ collection: () => ({}) } as never, {
      stations: [],
      featureFlags: { resolve: async () => false },
    });
    bridge.setStaticToolsForMca('app.hello', [{ name: 'hello', description: '', inputSchema: { type: 'object', properties: {} } }]);
    bridge.setStaticToolsForMca('app.company-os', [{ name: 'get-org-chart', description: '', inputSchema: { type: 'object', properties: {} } }]);
    bridge.setStaticToolsForMca('app.empty', []);
    expect(bridge.servedAppIds()).toEqual(['app.company-os', 'app.hello']);
    void (bridge as any).adapter.shutdown();
  });
});
