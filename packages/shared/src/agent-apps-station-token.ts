import { createHmac } from 'crypto';

export const STATION_TOKEN_ENV = 'AGENT_APPS_STATION_TOKEN';

const MASTER_KEY = /^[0-9a-fA-F]{64}$/;

export function derivedStationToken(masterKeyHex: string): string {
  if (!MASTER_KEY.test(masterKeyHex)) {
    throw new Error('The Teros master key is not 32 bytes of hex: no Station token can be derived from it');
  }
  return createHmac('sha256', Buffer.from(masterKeyHex, 'hex')).update('teros:agent-apps-station-token:v1').digest('hex');
}

export function stationToken(
  env: Record<string, string | undefined>,
  masterKeyHex: string | undefined,
): string | undefined {
  const set = env[STATION_TOKEN_ENV]?.trim();
  if (set) return set;
  return masterKeyHex && MASTER_KEY.test(masterKeyHex) ? derivedStationToken(masterKeyHex) : undefined;
}
