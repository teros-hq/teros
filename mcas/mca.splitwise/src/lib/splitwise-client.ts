/**
 * Splitwise API Client
 *
 * Minimal HTTP client for the Splitwise REST API v3.0.
 * Base URL: https://secure.splitwise.com/api/v3.0
 * Auth header: Authorization: Bearer <SPLITWISE_API_KEY>
 *
 * Splitwise quirk (documented in the official OpenAPI spec): several POST
 * endpoints answer HTTP 200 even when the operation FAILED. The failure is only
 * visible in the body (`success: false` and/or a non-empty `errors`). Every
 * response therefore goes through `assertSuccessBody`, so a failed operation is
 * never reported to the agent as a success.
 *
 * No retries and no fallbacks on purpose: failures surface to the caller as-is.
 */

import type { ToolContext } from '@teros/mca-sdk';

// @todo clawd - 2026.11.19 : OAuth2 (authorization code) is not wired — the manifest schema allows a single auth.type per app; add it once the platform supports api-key + oauth2 side by side.

// =============================================================================
// TYPES
// =============================================================================

export interface SplitwiseSecrets {
  SPLITWISE_API_KEY?: string;
}

export type QueryValue = string | number | boolean | undefined | null;

export interface SplitwiseRequestOptions {
  method?: 'GET' | 'POST';
  /** Query string parameters (GET). `undefined`/`null` values are dropped. */
  params?: Record<string, QueryValue>;
  /** JSON body (POST). */
  body?: Record<string, unknown>;
}

// =============================================================================
// CONSTANTS
// =============================================================================

export const BASE_URL = 'https://secure.splitwise.com/api/v3.0';

export const MISSING_KEY_MESSAGE =
  'Splitwise API key not configured. Set SPLITWISE_API_KEY in the app settings ' +
  '(generate it on your app page at https://secure.splitwise.com/apps).';

export const AUTH_FAILED_MESSAGE =
  'Splitwise authentication failed (401): the API key is invalid, revoked or expired. ' +
  'Generate a new key on your app page at https://secure.splitwise.com/apps and update ' +
  'SPLITWISE_API_KEY in the app settings.';

// =============================================================================
// URL BUILDING
// =============================================================================

/** Build the absolute URL for an endpoint path plus optional query params. */
export function buildUrl(path: string, params?: Record<string, QueryValue>): string {
  let url = `${BASE_URL}${path}`;
  if (params) {
    const searchParams = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        searchParams.append(key, String(value));
      }
    }
    const qs = searchParams.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

// =============================================================================
// 200-OK-BUT-FAILED HANDLING
// =============================================================================

/** True when Splitwise's `errors` field carries at least one error. */
function hasErrors(errors: unknown): boolean {
  if (errors === undefined || errors === null) return false;
  if (typeof errors === 'string') return errors.length > 0;
  if (Array.isArray(errors)) return errors.length > 0;
  if (typeof errors === 'object') return Object.keys(errors as object).length > 0;
  return true;
}

/** Flatten Splitwise's error payload (string | string[] | {field: string[]}) into one line. */
export function formatErrors(errors: unknown): string {
  if (typeof errors === 'string') return errors;
  if (Array.isArray(errors)) return errors.map((e) => formatErrors(e)).join('; ');
  if (errors && typeof errors === 'object') {
    return Object.entries(errors as Record<string, unknown>)
      .map(([field, msgs]) => `${field}: ${formatErrors(msgs)}`)
      .join('; ');
  }
  return String(errors);
}

/**
 * Throw if a 2xx body actually describes a failure.
 *
 * A body is a failure when ANY of these holds:
 * - `success === false`
 * - `errors` is present and non-empty
 * - `error` is a non-empty string
 */
export function assertSuccessBody(endpoint: string, body: unknown): void {
  if (body === null || typeof body !== 'object') return;
  const b = body as Record<string, unknown>;
  if (b.success === false || hasErrors(b.errors)) {
    const detail = hasErrors(b.errors) ? formatErrors(b.errors) : 'no error detail returned';
    throw new Error(`Splitwise ${endpoint} failed (HTTP 200 but operation not successful): ${detail}`);
  }
  if (typeof b.error === 'string' && b.error.length > 0) {
    throw new Error(`Splitwise ${endpoint} failed: ${b.error}`);
  }
}

// =============================================================================
// HTTP ERROR MAPPING
// =============================================================================

function describeHttpError(status: number, text: string): string {
  let detail = text;
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    if (hasErrors(json.errors)) detail = formatErrors(json.errors);
    else if (typeof json.error === 'string') detail = json.error;
  } catch {
    // body is not JSON — keep the raw text as the detail
  }
  switch (status) {
    case 401:
      return AUTH_FAILED_MESSAGE;
    case 403:
      return `Splitwise API error 403: forbidden — the account is not allowed to do this. ${detail}`;
    case 404:
      return `Splitwise API error 404: not found. ${detail}`;
    case 429:
      return `Splitwise API error 429: rate limit exceeded. Wait before retrying. ${detail}`;
    default:
      return `Splitwise API error ${status}: ${detail}`;
  }
}

// =============================================================================
// CLIENT
// =============================================================================

export async function splitwiseRequest(
  context: ToolContext,
  endpoint: string,
  options: SplitwiseRequestOptions = {},
): Promise<Record<string, unknown>> {
  const userSecrets = (await context.getUserSecrets()) as SplitwiseSecrets;
  const apiKey = userSecrets.SPLITWISE_API_KEY;
  if (!apiKey) throw new Error(MISSING_KEY_MESSAGE);

  const { method = 'GET', params, body } = options;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(buildUrl(endpoint, params), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  if (!response.ok) throw new Error(describeHttpError(response.status, text));

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Splitwise ${endpoint} returned a non-JSON response (HTTP ${response.status}).`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Splitwise ${endpoint} returned an unexpected response shape.`);
  }
  assertSuccessBody(endpoint, parsed);
  return parsed as Record<string, unknown>;
}

/** Validate credentials with the cheapest authenticated call. */
export async function validateCredentials(context: ToolContext): Promise<void> {
  await splitwiseRequest(context, '/get_current_user');
}

// =============================================================================
// ARGUMENT HELPERS
// =============================================================================

type Args = Record<string, unknown>;

/** Integer id argument. Accepts integers or integer strings; anything else throws. */
export function intArg(args: Args, name: string, required: true): number;
export function intArg(args: Args, name: string, required?: false): number | undefined;
export function intArg(args: Args, name: string, required = false): number | undefined {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n)) {
    throw new Error(`${name} must be an integer (got ${JSON.stringify(v)}).`);
  }
  return n;
}

export function strArg(args: Args, name: string, required: true): string;
export function strArg(args: Args, name: string, required?: false): string | undefined;
export function strArg(args: Args, name: string, required = false): string | undefined {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  if (typeof v !== 'string') throw new Error(`${name} must be a string.`);
  return v;
}

/** Splitwise money: decimal string with at most 2 decimals. Numbers are normalised. */
export function moneyArg(args: Args, name: string, required: true): string;
export function moneyArg(args: Args, name: string, required?: false): string | undefined;
export function moneyArg(args: Args, name: string, required = false): string | undefined {
  const v = args?.[name];
  if (v === undefined || v === null || v === '') {
    if (required) throw new Error(`${name} is required.`);
    return undefined;
  }
  return normalizeMoney(name, v);
}

export function normalizeMoney(name: string, v: unknown): string {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^\d+(\.\d{1,2})?$/.test(s)) {
    throw new Error(
      `${name} must be a non-negative decimal with at most 2 decimal places, e.g. "25.00" (got ${JSON.stringify(v)}).`,
    );
  }
  return s;
}

export interface ExpenseUserShare {
  user_id?: number;
  email?: string;
  first_name?: string;
  last_name?: string;
  paid_share: string | number;
  owed_share: string | number;
}

/**
 * Flatten a list of shares into Splitwise's `users__{index}__{property}` keys.
 * Each share must be identified by `user_id`, or by `email` + `first_name` + `last_name`
 * (per the OpenAPI spec), and must carry `paid_share` and `owed_share`.
 */
export function flattenUserShares(users: unknown): Record<string, string | number> {
  if (!Array.isArray(users) || users.length === 0) {
    throw new Error('users must be a non-empty array of shares.');
  }
  const out: Record<string, string | number> = {};
  users.forEach((raw, i) => {
    if (raw === null || typeof raw !== 'object') throw new Error(`users[${i}] must be an object.`);
    const u = raw as Record<string, unknown>;
    const hasId = u.user_id !== undefined && u.user_id !== null;
    const hasInfo = !!u.email && !!u.first_name && !!u.last_name;
    if (!hasId && !hasInfo) {
      throw new Error(`users[${i}] must have user_id, or email + first_name + last_name.`);
    }
    if (hasId) {
      const id = typeof u.user_id === 'string' ? Number(u.user_id) : u.user_id;
      if (typeof id !== 'number' || !Number.isInteger(id)) {
        throw new Error(`users[${i}].user_id must be an integer.`);
      }
      out[`users__${i}__user_id`] = id;
    } else {
      out[`users__${i}__email`] = u.email as string;
      out[`users__${i}__first_name`] = u.first_name as string;
      out[`users__${i}__last_name`] = u.last_name as string;
    }
    out[`users__${i}__paid_share`] = normalizeMoney(`users[${i}].paid_share`, u.paid_share);
    out[`users__${i}__owed_share`] = normalizeMoney(`users[${i}].owed_share`, u.owed_share);
  });
  return out;
}

/**
 * Flatten people (no shares) into `users__{index}__{property}` keys — used by
 * create_group (user_id | first_name | last_name | email) and create_friends
 * (first_name | last_name | email).
 */
export function flattenPeople(
  users: unknown,
  allowed: readonly string[],
  identity: (u: Record<string, unknown>) => boolean,
  identityHint: string,
): Record<string, string | number> {
  if (!Array.isArray(users) || users.length === 0) {
    throw new Error('users must be a non-empty array.');
  }
  const out: Record<string, string | number> = {};
  users.forEach((raw, i) => {
    if (raw === null || typeof raw !== 'object') throw new Error(`users[${i}] must be an object.`);
    const u = raw as Record<string, unknown>;
    for (const key of Object.keys(u)) {
      if (!allowed.includes(key)) {
        throw new Error(`users[${i}].${key} is not supported (allowed: ${allowed.join(', ')}).`);
      }
    }
    if (!identity(u)) throw new Error(`users[${i}] ${identityHint}`);
    for (const key of allowed) {
      const v = u[key];
      if (v === undefined || v === null || v === '') continue;
      if (key === 'user_id') {
        const id = typeof v === 'string' ? Number(v) : v;
        if (typeof id !== 'number' || !Number.isInteger(id)) {
          throw new Error(`users[${i}].user_id must be an integer.`);
        }
        out[`users__${i}__user_id`] = id;
      } else {
        out[`users__${i}__${key}`] = String(v);
      }
    }
  });
  return out;
}
