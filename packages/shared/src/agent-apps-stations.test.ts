import { describe, expect, it } from 'bun:test';
import { parseAgentAppsStations } from './agent-apps-stations';

describe('parseAgentAppsStations', () => {
  it('[ASTAT-AC-1] unset or blank is an empty map', () => {
    expect(parseAgentAppsStations(undefined)).toEqual({});
    expect(parseAgentAppsStations(null)).toEqual({});
    expect(parseAgentAppsStations('')).toEqual({});
    expect(parseAgentAppsStations('   ')).toEqual({});
  });

  it('[ASTAT-AC-1] a JSON object is returned as given', () => {
    const raw = '{"mca.github":{"url":"http://github-station:3000","token":"t"}}';
    expect(parseAgentAppsStations(raw)).toEqual({
      'mca.github': { url: 'http://github-station:3000', token: 't' },
    });
  });

  it('[ASTAT-AC-1] invalid JSON and non-objects name AGENT_APPS_STATIONS and throw', () => {
    for (const raw of ['{', '[]', '"station"', '1', 'null']) {
      expect(() => parseAgentAppsStations(raw)).toThrow(/AGENT_APPS_STATIONS/);
    }
  });
});
