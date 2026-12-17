/**
 * What the Teros Station needs to start, read from the environment.
 *
 * Nothing has a default: a missing value stops the process with its name
 * (AASTN Constraints, "No fallbacks").
 */

import { isIP } from 'node:net';
import { mcaMoveOf } from '@teros/shared';

/** The settings of the Teros Station process. @spec AASTN-REQ-1 */
export interface StationConfig {
  /** The Station's id: secrets and data are tied to it. */
  stationId: string;
  /** Where the Station is reached from outside (OAuth callbacks, Object links), through nginx. */
  publicUrl: string;
  /** The internal address it listens on. */
  host: string;
  port: number;
  /** The credential the Teros backend (the Teros Principal) calls the Station with. */
  apiKey: string;
  /**
   * The Station's home Workspace. `StationServer` of `@agentapps/station`
   * 0.3.0 requires one and has no default (agentapps spec STADMIN).
   */
  homeWorkspaceId: string;
  /** Directory of the bytes of Objects (the backend's `AGENT_APPS_OBJECT_STORAGE_PATH`). */
  objectStoragePath: string;
  /**
   * The Teros backend's internal address. `app.teros.core` reads Teros through
   * it, with the Station's API key, never through the database (AASTN-REQ-12).
   */
  backendUrl: string;
  stationDatabase?: string;
  /**
   * How long the Station waits for an app's answer to a tool call, in ms.
   * Unset: the vendored Station's own 30 s. A `relay` app waits at least the
   * MCA's own limit (AASTN-REQ-19).
   */
  toolCallTimeoutMs?: number;
  /**
   * The MCAs whose replacement the Station serves from its native agentapps
   * package instead of the MCA's handlers. Unset: none, the handlers as before
   * (AASTN-REQ-22).
   */
  nativeApps?: string[];
}

/** Environment variable of each setting. */
export const STATION_ENV = {
  stationId: 'AGENT_APPS_STATION_ID',
  publicUrl: 'AGENT_APPS_STATION_PUBLIC_URL',
  host: 'AGENT_APPS_STATION_HOST',
  port: 'AGENT_APPS_STATION_PORT',
  apiKey: 'AGENT_APPS_STATION_TOKEN',
  homeWorkspaceId: 'AGENT_APPS_STATION_HOME_WORKSPACE_ID',
  objectStoragePath: 'AGENT_APPS_OBJECT_STORAGE_PATH',
  backendUrl: 'AGENT_APPS_TEROS_BACKEND_URL',
} as const;

export const STATION_DATABASE_ENV = 'AGENT_APPS_STATION_DATABASE';

/** Optional: the tool-call wait in ms (AASTN-REQ-19). Unset, the Station's 30 s. */
export const STATION_TOOL_CALL_TIMEOUT_ENV = 'AGENT_APPS_STATION_TOOL_CALL_TIMEOUT_MS';

/** Optional: MCA ids, comma-separated, served native (AASTN-REQ-22). Unset, none. */
export const STATION_NATIVE_APPS_ENV = 'AGENT_APPS_STATION_NATIVE_APPS';

const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;

function isInternalAddress(host: string): boolean {
  if (host === 'localhost') return true;
  const family = isIP(host);
  if (family === 4) {
    const [a, b] = host.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (family === 6) {
    const h = host.toLowerCase();
    return h === '::1' || h.startsWith('fc') || h.startsWith('fd');
  }
  return false;
}

/**
 * Read the Station's settings. Throws naming every variable that is missing,
 * and refuses a listen address that is not internal (loopback or private).
 *
 * @spec AASTN-REQ-1
 * @spec AASTN-REQ-22
 */
export function readStationConfig(env: Record<string, string | undefined>): StationConfig {
  const missing = Object.values(STATION_ENV).filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`The Teros Station cannot start: missing ${missing.join(', ')}`);
  }
  const value = (name: string): string => (env[name] as string).trim();

  const host = value(STATION_ENV.host);
  if (!isInternalAddress(host)) {
    throw new Error(
      `The Teros Station cannot start: ${STATION_ENV.host}=${host} is not an internal address (loopback or private network)`,
    );
  }
  const portText = value(STATION_ENV.port);
  const port = Number(portText);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`The Teros Station cannot start: ${STATION_ENV.port}=${portText} is not a port`);
  }

  const stationDatabase = env[STATION_DATABASE_ENV]?.trim();
  if (stationDatabase && !DATABASE_NAME.test(stationDatabase)) {
    throw new Error(
      `The Teros Station cannot start: ${STATION_DATABASE_ENV}=${stationDatabase} is not a database name (letters, digits, _ and -)`,
    );
  }

  const timeoutText = env[STATION_TOOL_CALL_TIMEOUT_ENV]?.trim();
  const toolCallTimeoutMs = timeoutText ? Number(timeoutText) : undefined;
  if (toolCallTimeoutMs !== undefined && (!Number.isInteger(toolCallTimeoutMs) || toolCallTimeoutMs <= 0)) {
    throw new Error(
      `The Teros Station cannot start: ${STATION_TOOL_CALL_TIMEOUT_ENV}=${timeoutText} is not a positive number of milliseconds`,
    );
  }

  const nativeText = env[STATION_NATIVE_APPS_ENV]?.trim();
  const nativeApps = nativeText ? nativeText.split(',').map((id) => id.trim()).filter(Boolean) : undefined;
  const notNative = (nativeApps ?? []).filter((id) => !mcaMoveOf(id)?.native);
  if (notNative.length > 0) {
    throw new Error(
      `The Teros Station cannot start: ${STATION_NATIVE_APPS_ENV} lists ${notNative.join(', ')}, which has no native app in the move table`,
    );
  }

  return {
    stationId: value(STATION_ENV.stationId),
    publicUrl: value(STATION_ENV.publicUrl),
    host,
    port,
    apiKey: value(STATION_ENV.apiKey),
    homeWorkspaceId: value(STATION_ENV.homeWorkspaceId),
    objectStoragePath: value(STATION_ENV.objectStoragePath),
    backendUrl: value(STATION_ENV.backendUrl),
    ...(stationDatabase ? { stationDatabase } : {}),
    ...(toolCallTimeoutMs !== undefined ? { toolCallTimeoutMs } : {}),
    ...(nativeApps?.length ? { nativeApps } : {}),
  };
}
