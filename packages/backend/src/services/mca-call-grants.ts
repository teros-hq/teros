import { randomBytes } from 'crypto';

export interface McaCallGrant {
  appId: string;
  userId: string;
  channelId?: string;
  workspaceId?: string;
  agentId?: string;
  /** The message that made the call, for what is asked from it. @spec DECI-REQ-12 */
  messageId?: string;
}

export const MCA_CALL_GRANT_PREFIX = 'call_';
const MAX_TTL_MS = 15 * 60 * 1000;

const grants = new Map<string, { grant: McaCallGrant; expiresAt: number }>();

function sweep(now: number): void {
  for (const [id, entry] of grants) {
    if (entry.expiresAt <= now) grants.delete(id);
  }
}

export function issueMcaCallGrant(grant: McaCallGrant, ttlMs = MAX_TTL_MS): string {
  const now = Date.now();
  sweep(now);
  const id = `${MCA_CALL_GRANT_PREFIX}${randomBytes(18).toString('base64url')}`;
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? Math.min(ttlMs, MAX_TTL_MS) : MAX_TTL_MS;
  grants.set(id, { grant: { ...grant }, expiresAt: now + ttl });
  return id;
}

/** Ends a grant when its tool call ends, so it cannot be used afterwards. */
export function revokeMcaCallGrant(id: string): void {
  grants.delete(id);
}

const GRANT_PATTERN = new RegExp(`${MCA_CALL_GRANT_PREFIX}[A-Za-z0-9_-]+`, 'g');

/** The text with every call grant replaced, for logs. */
export function redactMcaCallGrants(text: string): string {
  return text.replace(GRANT_PATTERN, `${MCA_CALL_GRANT_PREFIX}[redacted]`);
}

export function isMcaCallGrantId(value: string | undefined): value is string {
  return typeof value === 'string' && value.startsWith(MCA_CALL_GRANT_PREFIX);
}

export function resolveMcaCallGrant(id: string): McaCallGrant | null {
  const entry = grants.get(id);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    grants.delete(id);
    return null;
  }
  return { ...entry.grant };
}
