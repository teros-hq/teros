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
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`AGENT_APPS_STATIONS is not valid JSON: ${detail}`);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'AGENT_APPS_STATIONS must be a JSON object mapping an MCA id to a station',
    );
  }

  return parsed as AgentAppsStations;
}
