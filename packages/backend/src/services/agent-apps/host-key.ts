/**
 * Teros as a delegating Host of the Teros Station.
 *
 * The Teros Station answers, for each Teros workspace, one API Key derived
 * from the one Station token of the settings, all of them the Principal
 * `teros` marked `delegates: true` (packages/agent-apps-station
 * `teros-host-keys.ts`). The backend derives the same key for the workspace
 * that owns the app it calls, and names the calling agent as the Session's
 * Principal: in the Station that agent is `teros/<agentId>`.
 *
 * ZERO external dependencies.
 */

import { createHmac } from 'node:crypto';

/** The Teros backend's Principal in the Teros Station. */
export const TEROS_HOST_PRINCIPAL = 'teros';

/**
 * The Teros backend's API Key in one workspace. The same derivation as the
 * Teros Station's `terosHostKey`.
 *
 * @spec AASTN-REQ-5
 */
export function terosHostKey(token: string, workspaceId: string): string {
  return `aak_${createHmac('sha256', token).update(`teros-host:${workspaceId}`).digest('hex')}`;
}

/**
 * An agent's Principal id in the Station.
 *
 * @spec AASTN-REQ-5
 */
export function agentPrincipalId(agentId: string): string {
  return `${TEROS_HOST_PRINCIPAL}/${agentId}`;
}
