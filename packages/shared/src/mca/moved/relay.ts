import type { McaMove } from './types';

/**
 * The replacement id of an MCA: `mca.teros.x` → `app.teros.x`; any other
 * `mca.x` → `app.mca.x`, so a connector's replacement never takes the id of
 * its agentapps namesake (`app.github` is that app's).
 *
 * @spec AASTN-REQ-18
 */
export function relayAppIdOf(mcaId: string): string {
  return mcaId.startsWith('mca.teros.') ? mcaId.replace(/^mca\./, 'app.') : mcaId.replace(/^mca\./, 'app.mca.');
}

/** A `relay` line of the table for `mcaId`. @spec AASTN-REQ-18 */
export function relayMove(mcaId: string): McaMove {
  return { mcaId, appId: relayAppIdOf(mcaId), mode: 'relay' };
}
