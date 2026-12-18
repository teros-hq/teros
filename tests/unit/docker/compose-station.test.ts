import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { derivedStationToken, stationToken } from '@teros/shared';

const root = resolve(import.meta.dir, '../../..');
const compose = readFileSync(resolve(root, 'docker-compose.yml'), 'utf-8');
const envExample = readFileSync(resolve(root, '.env.example'), 'utf-8');

function services(): Map<string, string> {
  const body = compose.slice(compose.indexOf('\nservices:\n') + 1).split(/\n(?=[^\s#])/)[0];
  const out = new Map<string, string>();
  const parts = body.split(/\n(?=  [a-z][\w-]*:\n)/).slice(1);
  for (const part of parts) {
    const name = part.match(/^  ([a-z][\w-]*):/)?.[1];
    if (name) out.set(name, part);
  }
  return out;
}

const KEY = 'a'.repeat(64);

describe('every install runs a Teros Station', () => {
  it('the station service has no profile: docker compose up starts it', () => {
    const station = services().get('station') ?? '';
    expect(station).toContain('container_name: ${TEROS_INSTALL:-teros}-station');
    expect(station).not.toMatch(/\n    profiles:/);
    expect(compose).not.toContain('agent-apps"]');
  });

  it('the backend reaches the compose Station unless .env names another', () => {
    const backend = services().get('backend') ?? '';
    expect(backend).toContain('AGENT_APPS_DEFAULT_STATION_URL: ${AGENT_APPS_DEFAULT_STATION_URL:-http://station:10031}');
  });

  it('the backend and the Station default to the same Station database, agentapps', () => {
    const all = services();
    for (const name of ['backend', 'station']) {
      expect(all.get(name) ?? '').toContain('AGENT_APPS_STATION_DATABASE: ${AGENT_APPS_STATION_DATABASE:-agentapps}');
    }
  });

  it('the Station has a fixed id and a home workspace of its own, and both read the same token variable', () => {
    const all = services();
    const station = all.get('station') ?? '';
    expect(station).toContain('AGENT_APPS_STATION_ID: ${AGENT_APPS_STATION_ID:-teros}');
    expect(station).toContain('AGENT_APPS_STATION_HOME_WORKSPACE_ID: ${AGENT_APPS_STATION_HOME_WORKSPACE_ID:-station}');
    for (const name of ['backend', 'station']) {
      expect(all.get(name) ?? '').toContain('AGENT_APPS_STATION_TOKEN: ${AGENT_APPS_STATION_TOKEN:-}');
      expect(all.get(name) ?? '').toContain('./.secrets:/app/.secrets:ro');
    }
  });

  it('.env.example asks for no profile and no Station setting', () => {
    expect(envExample).not.toMatch(/^COMPOSE_PROFILES=/m);
    expect(envExample).not.toMatch(/^AGENT_APPS_STATION_[A-Z_]+=/m);
    expect(envExample).not.toMatch(/^AGENT_APPS_DEFAULT_STATION_URL=/m);
  });
});

describe('the Station token', () => {
  it('is the one in AGENT_APPS_STATION_TOKEN when set', () => {
    expect(stationToken({ AGENT_APPS_STATION_TOKEN: ' mine ' }, KEY)).toBe('mine');
  });

  it('unset, the backend and the Station derive the same one from the master key, which it does not reveal', () => {
    const backend = stationToken({}, KEY);
    const station = stationToken({ AGENT_APPS_STATION_TOKEN: '' }, KEY);
    expect(backend).toBe(station);
    expect(backend).toBe(derivedStationToken(KEY));
    expect(backend).toMatch(/^[0-9a-f]{64}$/);
    expect(backend).not.toBe(KEY);
    expect(stationToken({}, 'b'.repeat(64))).not.toBe(backend);
  });

  it('is none without a master key, or with one that is not 32 bytes of hex', () => {
    expect(stationToken({}, undefined)).toBeUndefined();
    expect(stationToken({}, 'abc')).toBeUndefined();
    expect(() => derivedStationToken('abc')).toThrow('not 32 bytes of hex');
  });
});

describe('the Station on a Mongo with auth or a replica set', () => {
  const read = (path: string) => readFileSync(resolve(root, path), 'utf-8');

  it('auth.yml connects the Station as the rw user, like the backend', () => {
    const auth = read('docker/compose/auth.yml');
    const station = auth.slice(auth.indexOf('\n  station:\n'));
    expect(station).toContain('MONGODB_URI: mongodb://${MONGO_RW_USER:-teros_rw}:${MONGO_RW_PASSWORD}@mongodb:27017/teros?authSource=admin');
    expect(auth).toContain('MONGO_STATION_DATABASE: ${AGENT_APPS_STATION_DATABASE:-agentapps}');
  });

  it('replset.yml connects the Station directly to the single member', () => {
    const replset = read('docker/compose/replset.yml');
    const station = replset.slice(replset.indexOf('\n  station:\n'));
    expect(station).toContain('MONGODB_URI: mongodb://mongodb:27017/?directConnection=true');
  });

  it('[AASTN-AC-49] a fresh volume gives both role users their role on the Station database too, and rw dbAdmin for validators', () => {
    const init = read('docker/mongo-init/01-create-users.js');
    expect(init).toContain("process.env.MONGO_STATION_DATABASE || 'agentapps'");
    expect(init).toContain("{ role: 'readWrite', db: stationDbName }");
    expect(init).toContain("{ role: 'dbAdmin', db: dbName }");
    expect(init).toContain("{ role: 'read', db: stationDbName }");
  });

  it('[AASTN-AC-49] an existing deployment grants the users the roles they lack, reading every password inside the container', () => {
    const script = read('scripts/security/mongo-create-users.sh');
    expect(script).toContain('admin.grantRolesToUser(u.user, u.roles)');
    expect(script).toContain("{ role: 'dbAdmin', db: dbName }");
    expect(script).toContain("env.MONGO_STATION_DATABASE || 'agentapps'");
    expect(script).toContain('docker compose ps -q mongodb');
    expect(script).not.toContain('exists — skipping');
    expect(script).not.toMatch(/ -p "\$|--password|pwd: '\$/);
  });

  it('the auth healthcheck pings without credentials, so no password is in a process list', () => {
    const auth = read('docker/compose/auth.yml');
    const healthcheck = auth.slice(auth.indexOf('healthcheck:'), auth.indexOf('\n\n', auth.indexOf('healthcheck:')));
    expect(healthcheck).toContain("db.adminCommand('ping').ok");
    expect(healthcheck).not.toContain('PASSWORD');
    expect(healthcheck).not.toContain(' -p ');
  });
});
