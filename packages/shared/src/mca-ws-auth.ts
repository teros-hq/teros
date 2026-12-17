/**
 * MCA WebSocket authentication — HMAC-SHA256 challenge-response
 *
 * Spec MCACONN-REQ-5 (security audit finding TRS-08).
 *
 * The backend gives each spawned MCA a per-app secret through the
 * `MCA_WS_SECRET` environment variable. The secret is NEVER transmitted: not in
 * the URL, not in a header, not in any message. When the MCA opens the
 * `/mca` WebSocket, the backend sends a random nonce (`auth_challenge`) and the
 * MCA answers with an HMAC of that nonce (`auth_response`). A captured or
 * logged handshake cannot be replayed, because every connection gets a new
 * nonce.
 *
 * Same construction as the backend→MCA tool-call signature
 * (`mca-request-auth.ts`, incident-2026-08-14 Layer B): HMAC-SHA256,
 * hex-encoded, compared with `timingSafeEqual`, fail-closed.
 *
 * Signed payload: `teros-mca-ws-auth-v1:appId:nonce`. The prefix keeps this
 * signature from ever being valid in another protocol that uses HMAC.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

/** Domain-separation prefix of the signed payload. */
export const MCA_WS_AUTH_CONTEXT = 'teros-mca-ws-auth-v1';

export interface McaWsChallengePayload {
  appId: string;
  nonce: string;
}

/**
 * A fresh random nonce for one handshake (32 bytes, hex).
 * @spec MCACONN-REQ-5
 */
export function createWsChallengeNonce(): string {
  return randomBytes(32).toString('hex');
}

/**
 * Build the canonical string that gets signed. Both fields are required —
 * fail-closed, like `buildSignaturePayload`.
 * @spec MCACONN-REQ-5
 */
export function buildWsChallengePayload(payload: McaWsChallengePayload): string {
  if (!payload.appId) throw new Error('[McaWsAuth] appId is required for signing');
  if (!payload.nonce) throw new Error('[McaWsAuth] nonce is required for signing');
  return `${MCA_WS_AUTH_CONTEXT}:${payload.appId}:${payload.nonce}`;
}

/**
 * Answer a challenge: HMAC-SHA256 of the payload with the per-app secret,
 * hex-encoded.
 * @spec MCACONN-REQ-5
 */
export function signWsChallenge(payload: McaWsChallengePayload, secret: string): string {
  if (!secret) throw new Error('[McaWsAuth] secret is required for signing');
  return createHmac('sha256', secret).update(buildWsChallengePayload(payload), 'utf8').digest('hex');
}

/**
 * Check an answer. True only when every input is present and the signature
 * matches exactly (constant-time comparison). Anything else → false.
 * @spec MCACONN-REQ-5
 */
export function verifyWsChallenge(
  payload: McaWsChallengePayload,
  signature: unknown,
  secret: string,
): boolean {
  if (!secret || typeof signature !== 'string' || !signature) return false;
  if (!payload.appId || !payload.nonce) return false;
  try {
    const a = Buffer.from(signWsChallenge(payload, secret), 'utf8');
    const b = Buffer.from(signature, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
