/** The Teros Station process refuses to start without its settings. */

import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STATION_ENV } from './config';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

const COMPLETE: Record<string, string> = {
  [STATION_ENV.stationId]: 'stn_teros_test',
  [STATION_ENV.publicUrl]: 'https://station.example.com',
  [STATION_ENV.host]: '127.0.0.1',
  [STATION_ENV.port]: '10031',
  [STATION_ENV.apiKey]: 'secret-token',
  [STATION_ENV.homeWorkspaceId]: 'work_home',
  [STATION_ENV.objectStoragePath]: '/tmp/objects',
};

function run(env: Record<string, string>) {
  return spawnSync(process.execPath, [MAIN], {
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
}

describe('Teros Station process', () => {
  for (const name of [STATION_ENV.stationId, STATION_ENV.publicUrl, STATION_ENV.apiKey]) {
    it(`[AASTN-AC-1] the process exits without ${name}, naming it`, () => {
      // Empty rather than absent: a repo-root .env never overrides a set variable.
      const result = run({ ...COMPLETE, [name]: '' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(name);
    });
  }
});
