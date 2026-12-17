/**
 * Per-app Agent Apps station overrides from `AGENT_APPS_STATIONS`.
 *
 * An unset variable is an empty map. A set variable that is not a JSON object
 * is a broken deploy and stops startup. The value is not replaced with `{}`.
 */

export type AgentAppsStations = Record<string, unknown>;

/**
 * Parse `AGENT_APPS_STATIONS`.
 *
 * @spec ASTAT-REQ-1
 */
export function parseAgentAppsStations(raw: string | undefined | null): AgentAppsStations {
  if (raw == null || raw.trim() === '') return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('AGENT_APPS_STATIONS is not valid JSON');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'AGENT_APPS_STATIONS must be a JSON object mapping an MCA id to a station',
    );
  }

  for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
    const url = typeof entry === 'string' ? entry : (entry as { url?: unknown } | null)?.url;
    if (!isStationUrl(url)) {
      throw new Error(`AGENT_APPS_STATIONS: the station of ${JSON.stringify(id)} has no http(s) url`);
    }
    const token = typeof entry === 'object' && entry !== null ? (entry as { token?: unknown }).token : undefined;
    if (token !== undefined && (typeof token !== 'string' || token.trim() === '')) {
      throw new Error(`AGENT_APPS_STATIONS: the token of ${JSON.stringify(id)} is not a string`);
    }
  }

  return parsed as AgentAppsStations;
}

function isStationUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.username === '' && url.password === '';
  } catch {
    return false;
  }
}

const BUNDLED_STATION_HOSTS = new Set(['station', 'localhost', '127.0.0.1', '[::1]']);

export function isBundledStationUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && BUNDLED_STATION_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}
