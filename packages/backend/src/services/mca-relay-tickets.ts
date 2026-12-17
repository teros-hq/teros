/**
 * One-time relay ids for MCAs the Station serves in `relay` mode (AASTN-REQ-18).
 *
 * The bridge issues one per call to a moved MCA's replacement, holding who
 * made the call (user, agent, channel) and which MCA and Workspace it is for,
 * and sends it to the Station as the call's `requestId`. The Station's app
 * hands it back on `POST /api/agent-apps/mca-relay`, which takes it once and
 * runs the call. The Station forwards a ticket, never an identity: what the
 * relayed call runs as is what the bridge put here (the call-grant pattern of
 * `mca-call-grants.ts`).
 *
 * Kept in memory, as the call grants: the relay comes back to the backend
 * that issued the id while its call to the Station is still open.
 */

import { randomBytes } from 'crypto';
import { MCA_RELAY_ID_PREFIX } from '@teros/shared';

/** What a relayed call runs as and for. */
export interface McaRelayTicket {
  /** The MCA the replacement fronts (`mca.teros.x`). */
  mcaId: string;
  /** The Workspace that owns the replacement and the parked MCA app. */
  ownerId: string;
  /** The replacement installation the call went to. */
  replacementAppId: string;
  /** The tool, as the MCA names it. */
  tool: string;
  userId?: string;
  agentId?: string;
  channelId?: string;
  workspaceId?: string;
  userDisplayName?: string;
  userAvatarUrl?: string;
  /** The caller's cancel: it aborts the relayed call. */
  signal?: AbortSignal;
  /** UI path (app.execute-tool): skip the 200K LLM-context truncation. */
  skipTruncation?: boolean;
}

/** What the MCA answered, as the local MCA manager gives it. */
export interface McaRelayOutcome {
  output: string;
  isError: boolean;
  mcaId: string;
  attachments?: Array<{ url: string; mime: string; filename?: string }>;
}

/** The relay id prefix, shared with the Station (it tells a relayed call by it). */
export const MCA_RELAY_PREFIX = MCA_RELAY_ID_PREFIX;
const DEFAULT_TTL_MS = 15 * 60 * 1000;

interface Entry {
  ticket: McaRelayTicket;
  expiresAt: number;
  /** Set when the ticket is taken: the relayed call's outcome. */
  outcome?: Promise<McaRelayOutcome>;
}

const tickets = new Map<string, Entry>();

function sweep(now: number): void {
  for (const [id, entry] of tickets) {
    if (entry.expiresAt <= now && !entry.outcome) tickets.delete(id);
  }
}

/** Issue a relay id for one call. @spec AASTN-REQ-18 */
export function issueMcaRelayTicket(ticket: McaRelayTicket, ttlMs = DEFAULT_TTL_MS): string {
  const now = Date.now();
  sweep(now);
  const id = `${MCA_RELAY_PREFIX}${randomBytes(18).toString('base64url')}`;
  tickets.set(id, { ticket: { ...ticket }, expiresAt: now + ttlMs });
  return id;
}

/**
 * Take a relay id once and run its call with `run`. Null when the id is
 * unknown, expired or already taken: the call is not run again.
 *
 * @spec AASTN-REQ-18
 */
export function takeMcaRelayTicket(
  id: string,
  run: (ticket: McaRelayTicket) => Promise<McaRelayOutcome>,
): Promise<McaRelayOutcome> | null {
  const entry = tickets.get(id);
  if (!entry || entry.outcome || entry.expiresAt <= Date.now()) return null;
  entry.outcome = run({ ...entry.ticket });
  return entry.outcome;
}

/** The outcome of the relayed call of `id`, when the Station's app relayed it. */
export function relayedOutcome(id: string): Promise<McaRelayOutcome> | undefined {
  return tickets.get(id)?.outcome;
}

/** Forget a relay id: a late relay with it is refused. */
export function releaseMcaRelayTicket(id: string): void {
  tickets.delete(id);
}
