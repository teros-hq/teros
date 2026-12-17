/**
 * The MCAs the Teros Station can serve as Agent Apps: one line per MCA, in one
 * file per family. A Workspace moves an MCA by listing its id in the flag
 * `agent-apps.moved` (AASTN-REQ-18).
 *
 * @spec AASTN-REQ-18
 */

import { ACTIONS_MOVES } from './actions';
import { CONNECTOR_MOVES } from './connectors';
import { CORE_MOVES } from './core';
import { DORMANT_MOVES } from './dormant';
import { HANDLERS_MOVES } from './handlers';
import { MACHINE_MOVES } from './machine';
import type { McaMove } from './types';
import { USER_MOVES } from './user';
import { WS_MOVES } from './ws';

export type { McaMove, McaMoveMode } from './types';
export { CONNECTOR_MCA_IDS } from './connectors';
export { DORMANT_MCA_IDS } from './dormant';
export { relayAppIdOf } from './relay';
export { USER_MCA_IDS } from './user';

/**
 * How long the kernel's MCA manager waits for an MCA container's answer to a
 * tool call (`McaHttpClient`). A `relay` call runs under it, so the Station
 * waits at least this long for a relay app (AASTN-REQ-19).
 */
export const MCA_TOOL_CALL_MS = 120_000;

/** The per-Workspace list of the MCA ids that move. Default `[]`: nothing moves. */
export const MOVED_MCAS_FLAG = 'agent-apps.moved';

/** Every MCA the Station can serve, in family order. */
export const MCA_MOVES: readonly McaMove[] = [
  ...HANDLERS_MOVES,
  ...ACTIONS_MOVES,
  ...WS_MOVES,
  ...MACHINE_MOVES,
  ...CORE_MOVES,
  ...USER_MOVES,
  ...CONNECTOR_MOVES,
  ...DORMANT_MOVES,
];

/** The move of an MCA, by the MCA's id. @spec AASTN-REQ-18 */
export function mcaMoveOf(mcaId: string): McaMove | undefined {
  return MCA_MOVES.find((m) => m.mcaId === mcaId);
}

/** The prefix of the one-time relay ids Teros sends as a relayed call's `requestId`. @spec AASTN-REQ-18 */
export const MCA_RELAY_ID_PREFIX = 'relay_';

/** The move whose replacement is `appId`. @spec AASTN-REQ-18 */
export function mcaMoveByAppId(appId: string): McaMove | undefined {
  return MCA_MOVES.find((m) => m.appId === appId);
}

/**
 * The id Teros shows for a catalog id: a replacement reports its MCA's id, so
 * the chat renderers, tool records and capability checks keep matching; any
 * other id is itself, and so is a replacement with tools of its own
 * (`reportedAppMcaId` tells its installations apart).
 *
 * @spec AASTN-REQ-18
 */
export function reportedMcaId(catalogId: string): string {
  const move = mcaMoveByAppId(catalogId);
  return move && !move.ownTools ? move.mcaId : catalogId;
}

/**
 * The id Teros shows for an installation: the MCA's id for the installation
 * a move made (`movedFrom`), else `reportedMcaId` of its catalog id. An app
 * with tools of its own (`app.teros.core`) stays itself where it is installed
 * for itself.
 *
 * @spec AASTN-REQ-18
 */
export function reportedAppMcaId(app: { mcaId: string; movedFrom?: string }): string {
  return app.movedFrom ?? reportedMcaId(app.mcaId);
}
