import { describe, expect, it } from 'bun:test';
import { isBundledStationUrl, parseAgentAppsStations } from './agent-apps-stations';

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

  it('[ASTAT-AC-1] a parse error never repeats the value, which may hold a token', () => {
    const raw = '{"mca.github":{"url":"http://x","token":"sekret-123"';
    expect(() => parseAgentAppsStations(raw)).toThrow('AGENT_APPS_STATIONS is not valid JSON');
    try {
      parseAgentAppsStations(raw);
    } catch (err) {
      expect(String(err)).not.toContain('sekret');
    }
  });

  it('[ASTAT-AC-1] a station without an http(s) url, with credentials in it, or with a non-string token is refused', () => {
    for (const raw of [
      '{"a":{"token":"t"}}',
      '{"a":"file:///etc/passwd"}',
      '{"a":{"url":"not a url"}}',
      '{"a":{"url":"http://user:pw@host:1"}}',
      '{"a":{"url":"http://host:1","token":5}}',
    ]) {
      expect(() => parseAgentAppsStations(raw)).toThrow(/AGENT_APPS_STATIONS/);
    }
    expect(parseAgentAppsStations('{"a":"https://s.example:1"}')).toEqual({ a: 'https://s.example:1' });
  });
});

describe('isBundledStationUrl', () => {
  it('is the compose station service or a loopback address only', () => {
    for (const url of ['http://station:10031', 'http://127.0.0.1:10031', 'http://localhost:10341']) {
      expect(isBundledStationUrl(url)).toBe(true);
    }
    for (const url of [undefined, '', 'http://station.evil.example:10031', 'https://stations.example', 'ftp://station:1']) {
      expect(isBundledStationUrl(url)).toBe(false);
    }
  });
});
