/**
 * AASTN-REQ-22: the native apps (agentapps `app.teros.datetime` and
 * `app.teros.guide`, vendored) in place of the MCAs' handlers. The MCAs' own
 * tests compare both answers call by call (`datetime.harness.ts`,
 * `guide.harness.ts`).
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MCA_MOVES } from '@teros/shared';
import { readStationConfig, STATION_ENV, STATION_NATIVE_APPS_ENV } from '../config';
import { MCAS_DIR } from './mca-app';
import { moveApp, nativeMcaApp } from './native-app';
import { spawnApp } from './datetime.harness';

type Json = Record<string, any>;
const HANDLERS_MOVES = MCA_MOVES.filter((m) => m.native);

const BASE_ENV: Record<string, string> = {
  [STATION_ENV.stationId]: 'station_test',
  [STATION_ENV.publicUrl]: 'http://localhost:10341',
  [STATION_ENV.host]: '127.0.0.1',
  [STATION_ENV.port]: '10341',
  [STATION_ENV.apiKey]: 'k',
  [STATION_ENV.homeWorkspaceId]: 'work_home',
  [STATION_ENV.objectStoragePath]: '/tmp/objects',
  [STATION_ENV.backendUrl]: 'http://127.0.0.1:10300',
};

describe('AASTN-REQ-22 — native apps from agentapps', () => {
  it('[AASTN-AC-42] datetime and guide name their vendored agentapps package', () => {
    expect(HANDLERS_MOVES.map((m) => [m.mcaId, m.mode, m.native])).toEqual([
      ['mca.teros.datetime', 'handlers', '@agentapps/app.teros.datetime'],
      ['mca.teros.guide', 'handlers', '@agentapps/app.teros.guide'],
    ]);
  });

  for (const move of HANDLERS_MOVES) {
    it(`[AASTN-AC-42] ${move.appId} native lists exactly the MCA tools.json`, async () => {
      const entry = await nativeMcaApp(move);
      expect(entry.id).toBe(move.appId);
      const mca = JSON.parse(readFileSync(join(MCAS_DIR, move.mcaId, 'tools.json'), 'utf8')).tools as Json[];
      const listed = (await spawnApp(entry)({ type: 'list_tools' })).tools as Json[];
      expect(listed.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters, annotations: t.annotations }))).toEqual(
        mca
          .filter((t) => !t.name.startsWith('_'))
          .map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema, annotations: t.annotations })),
      );
    });
  }

  it('[AASTN-AC-42] the setting picks native per MCA; unset, the MCA handlers as before', async () => {
    const [datetime, guide] = HANDLERS_MOVES;
    const native = await nativeMcaApp(datetime);
    expect((await moveApp(datetime, ['mca.teros.datetime'])).factory).toBe(native.factory);
    expect((await moveApp(datetime, undefined)).factory).not.toBe(native.factory);
    expect((await moveApp(guide, ['mca.teros.datetime'])).version).toBe(
      JSON.parse(readFileSync(join(MCAS_DIR, guide.mcaId, 'manifest.json'), 'utf8')).version,
    );
    expect((await moveApp(guide, ['mca.teros.guide'])).sourcePath).toContain('app.teros.guide');
  });

  it('[AASTN-AC-42] AGENT_APPS_STATION_NATIVE_APPS: unset none, a list, and a stop on an MCA with no native app', () => {
    expect(readStationConfig(BASE_ENV).nativeApps).toBeUndefined();
    expect(
      readStationConfig({ ...BASE_ENV, [STATION_NATIVE_APPS_ENV]: ' mca.teros.datetime , mca.teros.guide ' }).nativeApps,
    ).toEqual(['mca.teros.datetime', 'mca.teros.guide']);
    expect(() => readStationConfig({ ...BASE_ENV, [STATION_NATIVE_APPS_ENV]: 'mca.teros.bash' })).toThrow(
      `${STATION_NATIVE_APPS_ENV} lists mca.teros.bash`,
    );
  });

  it('[AASTN-AC-42] a package that serves another id stops the start', async () => {
    await expect(
      nativeMcaApp({ ...HANDLERS_MOVES[0], appId: 'app.teros.other' }),
    ).rejects.toThrow('serves app.teros.datetime, not app.teros.other');
  });
});
