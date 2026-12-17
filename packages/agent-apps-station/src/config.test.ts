import { describe, expect, it } from 'bun:test';
import { readStationConfig, STATION_ENV } from './config';

const COMPLETE = {
  [STATION_ENV.stationId]: 'stn_teros_test',
  [STATION_ENV.publicUrl]: 'https://station.example.com',
  [STATION_ENV.host]: '127.0.0.1',
  [STATION_ENV.port]: '10031',
  [STATION_ENV.apiKey]: 'secret-token',
  [STATION_ENV.homeWorkspaceId]: 'work_home',
  [STATION_ENV.objectStoragePath]: '/tmp/objects',
  [STATION_ENV.backendUrl]: 'http://backend:3000',
};

describe('Teros Station settings', () => {
  for (const name of [STATION_ENV.stationId, STATION_ENV.publicUrl, STATION_ENV.apiKey, STATION_ENV.backendUrl]) {
    it(`[AASTN-AC-1] refuses to start without ${name} and names it`, () => {
      const env: Record<string, string | undefined> = { ...COMPLETE, [name]: undefined };
      expect(() => readStationConfig(env)).toThrow(name);
      expect(() => readStationConfig({ ...COMPLETE, [name]: '  ' })).toThrow(name);
    });
  }

  it('[AASTN-AC-1] reads every setting when all are present', () => {
    expect(readStationConfig(COMPLETE)).toEqual({
      stationId: 'stn_teros_test',
      publicUrl: 'https://station.example.com',
      host: '127.0.0.1',
      port: 10031,
      apiKey: 'secret-token',
      homeWorkspaceId: 'work_home',
      objectStoragePath: '/tmp/objects',
      backendUrl: 'http://backend:3000',
    });
  });

  it('listens on an internal address only', () => {
    for (const host of ['127.0.0.1', 'localhost', '10.0.0.5', '172.20.1.1', '192.168.1.9', '::1']) {
      expect(readStationConfig({ ...COMPLETE, [STATION_ENV.host]: host }).host).toBe(host);
    }
    for (const host of ['0.0.0.0', '::', '8.8.8.8', '172.32.0.1', 'station.example.com']) {
      expect(() => readStationConfig({ ...COMPLETE, [STATION_ENV.host]: host })).toThrow(
        STATION_ENV.host,
      );
    }
  });

  it('refuses a port that is not one', () => {
    expect(() => readStationConfig({ ...COMPLETE, [STATION_ENV.port]: 'abc' })).toThrow(
      STATION_ENV.port,
    );
  });
});
