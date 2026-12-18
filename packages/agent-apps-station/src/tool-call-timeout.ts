/**
 * How long the Teros Station waits for an app's answer to a tool call
 * (AASTN-REQ-19).
 *
 * The vendored `@agentapps/station` waits 30 s for every relayed message and
 * has no setting for it: its `sendAndWait(managed, message, timeoutMs = 30_000)`
 * is the only place the wait is decided. `applyToolCallTimeout` fills the wait
 * the Station leaves unset (the messages it relays for a Host, tool calls among
 * them) and keeps every wait it sets itself (session opens, intents, closes).
 *
 * @spec AASTN-REQ-19
 */

import type { StationServer } from '@agentapps/station';
import { MCA_TOOL_CALL_MS, mcaMoveByAppId } from '@teros/shared';

/** The vendored Station's own wait, kept when nothing is configured. */
export const STATION_TOOL_CALL_MS = 30_000;

/** What a relay adds on top of the MCA's own limit: the hops to Teros and back. */
export const RELAY_MARGIN_MS = 15_000;

/**
 * The wait for one message to `appId`: a tool call to a `relay` app waits at
 * least the MCA's own limit plus the relay margin; every other message the
 * configured wait (or the Station's 30 s).
 *
 * @spec AASTN-REQ-19
 */
export function toolCallWaitMs(appId: string, messageType: string | undefined, configured?: number): number {
  const base = configured ?? STATION_TOOL_CALL_MS;
  if (messageType !== 'tool_call') return STATION_TOOL_CALL_MS;
  return mcaMoveByAppId(appId)?.mode === 'relay' ? Math.max(base, MCA_TOOL_CALL_MS + RELAY_MARGIN_MS) : base;
}

type SendAndWait = (
  managed: { entry?: { id?: string } },
  message: { type?: string },
  timeoutMs?: number,
) => Promise<unknown>;

/**
 * Make `server` wait `toolCallWaitMs` for the messages it relays without a
 * wait of its own. Throws when the vendored Station has no `sendAndWait`, so a
 * new vendoring that moves it fails at start, not on the first long call.
 *
 * @spec AASTN-REQ-19
 */
export function applyToolCallTimeout(server: StationServer, configured?: number): void {
  const target = server as unknown as { sendAndWait?: SendAndWait };
  const sendAndWait = target.sendAndWait;
  if (typeof sendAndWait !== 'function') {
    throw new Error('The vendored @agentapps/station has no sendAndWait: the tool-call timeout cannot be set');
  }
  target.sendAndWait = function (this: unknown, managed, message, timeoutMs) {
    const wait = timeoutMs ?? toolCallWaitMs(String(managed?.entry?.id ?? ''), message?.type, configured);
    return sendAndWait.call(this, managed, message, wait);
  };
}
