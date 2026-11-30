/**
 * Whether community telemetry is on for this install, and what decided it.
 * Pure: reads only the environment it is given and the switch saved in Setup.
 *
 * @spec TELEM-REQ-2 TELEM-REQ-15
 */

export const DEFAULT_TELEMETRY_URL = 'https://telemetry.teros.ai';

export type TelemetrySource =
  | 'TEROS_TELEMETRY_URL'
  | 'DO_NOT_TRACK'
  | 'CI'
  | 'TEROS_TELEMETRY'
  | 'setup'
  | 'default';

export interface TelemetryState {
  enabled: boolean;
  source: TelemetrySource;
  /** Base URL reports are posted to; empty when the variable turned telemetry off. */
  url: string;
  /** True when a variable decides, so the Setup switch cannot change the outcome. */
  locked: boolean;
}

type Env = Record<string, string | undefined>;

const ON = new Set(['true', '1', 'yes', 'on']);
const OFF = new Set(['false', '0', 'no', 'off']);

function norm(raw: string | undefined): string {
  return (raw ?? '').trim().toLowerCase();
}

function flag(raw: string | undefined): boolean | undefined {
  const value = norm(raw);
  if (ON.has(value)) return true;
  if (OFF.has(value)) return false;
  return undefined;
}

export function resolveTelemetryUrl(env: Env): string {
  if (env.TEROS_TELEMETRY_URL === undefined) return DEFAULT_TELEMETRY_URL;
  return env.TEROS_TELEMETRY_URL.trim().replace(/\/+$/, '');
}

export function resolveTelemetryState(env: Env, savedSwitch?: boolean | null): TelemetryState {
  const url = resolveTelemetryUrl(env);
  const decided = (enabled: boolean, source: TelemetrySource): TelemetryState => ({
    enabled,
    source,
    url,
    locked: source !== 'setup' && source !== 'default',
  });

  if (url === '') return decided(false, 'TEROS_TELEMETRY_URL');
  const doNotTrack = norm(env.DO_NOT_TRACK);
  if (doNotTrack === '1' || doNotTrack === 'true') return decided(false, 'DO_NOT_TRACK');
  if (norm(env.CI) === 'true') return decided(false, 'CI');
  const variable = flag(env.TEROS_TELEMETRY);
  if (variable !== undefined) return decided(variable, 'TEROS_TELEMETRY');
  if (typeof savedSwitch === 'boolean') return decided(savedSwitch, 'setup');
  return decided(true, 'default');
}

/** The one line the backend logs at start. @spec TELEM-REQ-6 */
export function telemetryStartLine(state: TelemetryState): string {
  const why =
    state.source === 'default'
      ? 'default'
      : state.source === 'setup'
        ? 'the switch in Setup'
        : `the variable ${state.source}`;
  if (!state.enabled) return `[telemetry] off (decided by ${why}): no report leaves this install`;
  return (
    `[telemetry] on (decided by ${why}): one report a day, with no content or names, goes to ${state.url}. ` +
    'See it or turn it off in Setup > Telemetry, or set TEROS_TELEMETRY=false'
  );
}
