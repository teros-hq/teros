/**
 * `POST /api/agent-apps/mca-relay`: the Teros Station hands back a call to a
 * moved MCA's `relay` app (AASTN-REQ-18). Body `{ relayId, tool, arguments }`;
 * answer `{ output, isError, attachments? }`, what the MCA answered.
 *
 * Only the Teros Station may call it, with the Station token; with no token
 * configured nobody may. The relay id is the identity: one the bridge issued
 * for this very call, taken once. The Station never names a user, agent or
 * Workspace here. Our own glue, deleted with the MCA container manager.
 *
 * @spec AASTN-REQ-18
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { timingSafeStringEqual } from '../lib/http-security';
import { createLogger } from '../lib/logger';
import type { McaRelayOutcome } from '../services/mca-relay-tickets';

const log = createLogger('AgentAppsMcaRelay');

/** What the route needs from the bridge. */
export interface McaRelayRunner {
  runMcaRelay(relayId: string, tool: string, args: Record<string, unknown>): Promise<McaRelayOutcome> | null;
}

/** The route's path. */
export const MCA_RELAY_PATH = '/api/agent-apps/mca-relay';

/** Handle one relay request. @spec AASTN-REQ-18 */
export async function handleMcaRelay(
  req: IncomingMessage,
  res: ServerResponse,
  runner: McaRelayRunner,
  stationToken: string | undefined,
): Promise<void> {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const authHeader = req.headers['authorization'];
  if (!stationToken || !authHeader || !timingSafeStringEqual(authHeader, `Bearer ${stationToken}`)) {
    log.warn('Unauthorized MCA relay request');
    reply(401, { error: 'Unauthorized: Invalid or missing token' });
    return;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  let body: { relayId?: unknown; tool?: unknown; arguments?: unknown };
  try {
    body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  } catch {
    reply(400, { error: 'Invalid JSON' });
    return;
  }
  const { relayId, tool } = body;
  const args = body.arguments ?? {};
  if (typeof relayId !== 'string' || !relayId || typeof tool !== 'string' || !tool) {
    reply(400, { error: 'Missing required fields: relayId, tool' });
    return;
  }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    reply(400, { error: 'arguments must be an object' });
    return;
  }
  const outcome = runner.runMcaRelay(relayId, tool, args as Record<string, unknown>);
  if (!outcome) {
    log.warn({ tool }, 'MCA relay refused: unknown, expired or used relay id');
    reply(404, { error: 'Unknown, expired or already used relay id' });
    return;
  }
  try {
    const { output, isError, attachments } = await outcome;
    reply(200, { output, isError, ...(attachments ? { attachments } : {}) });
  } catch (err) {
    log.error({ err, tool }, 'MCA relay failed');
    reply(500, { error: err instanceof Error ? err.message : String(err) });
  }
}
