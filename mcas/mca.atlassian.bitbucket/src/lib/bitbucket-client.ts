/**
 * Bitbucket Cloud client (REST API 2.0, Bitbucket's own OAuth consumer flow).
 *
 * NOT the Atlassian gateway: Bitbucket Cloud has no cloudId and no
 * accessible-resources step. The token issued by
 * https://bitbucket.org/site/oauth2/access_token is a plain Bearer token used
 * directly against https://api.bitbucket.org/2.0 (verified: the official
 * swagger declares host api.bitbucket.org, basePath /2.0 and an `oauth2`
 * accessCode flow on bitbucket.org/site/oauth2/*). What plays the role of the
 * "site" is the WORKSPACE slug, which is a path segment of every call.
 *
 * Errors: no retries, no fallbacks, no swallowed catches. Bitbucket's
 * `{type:"error", error:{message, detail, fields}}` is returned verbatim.
 */

import type { ToolContext } from '@teros/mca-sdk';

// =============================================================================
// TYPES
// =============================================================================

export interface BitbucketSecrets {
  ACCESS_TOKEN?: string;
  REFRESH_TOKEN?: string;
  /** Optional extra field (manifest `extraFields`): default workspace slug. */
  BITBUCKET_WORKSPACE?: string;
}

export type QueryValue = string | number | boolean | undefined | null | ReadonlyArray<string | number>;

export interface BitbucketRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Query parameters. undefined/null dropped; arrays are sent as repeated keys. */
  params?: Record<string, QueryValue>;
  /** JSON body. */
  body?: unknown;
  /** Form body (src endpoint): multipart/form-data. Mutually exclusive with `body`. */
  form?: FormData;
  /** Return the response body unparsed: `true` = UTF-8 text (diffs, logs), `'base64'` = bytes (file contents). Default: JSON. */
  raw?: boolean | 'base64';
  headers?: Record<string, string>;
}

export interface BitbucketResult {
  /** Parsed JSON body, raw text when `raw`, or `null` for an empty body. */
  data: unknown;
  status: number;
  /** Location header (merge queue 202, src commit redirect). */
  location?: string;
  contentType?: string;
}

// =============================================================================
// CONSTANTS
// =============================================================================

export const API_BASE = 'https://api.bitbucket.org/2.0';

export const MISSING_TOKEN_MESSAGE =
  'AUTH_REQUIRED: Bitbucket account not connected. Connect your Bitbucket account (OAuth) in the app settings.';

export const AUTH_FAILED_MESSAGE =
  'Bitbucket authentication failed (401): the access token is invalid, expired or revoked. Reconnect your Bitbucket account in the app settings.';

/** Workspace / repository slug: letters, digits, `.`, `_`, `-`, `~`; or a `{uuid}`. */
export const SLUG_RE = /^(?:[A-Za-z0-9][A-Za-z0-9._~-]*|\{[0-9A-Fa-f-]{36}\})$/;

// =============================================================================
// ERRORS
// =============================================================================

export class BitbucketApiError extends Error {
  readonly status: number;
  readonly detail: string;
  readonly fields: Record<string, unknown>;
  readonly retryAfter?: string;
  readonly acceptedScopes?: string;
  readonly rawBody: string;

  constructor(
    message: string,
    details: {
      status: number;
      detail?: string;
      fields?: Record<string, unknown>;
      retryAfter?: string;
      acceptedScopes?: string;
      rawBody?: string;
    },
  ) {
    super(message);
    this.name = 'BitbucketApiError';
    this.status = details.status;
    this.detail = details.detail ?? '';
    this.fields = details.fields ?? {};
    this.retryAfter = details.retryAfter;
    this.acceptedScopes = details.acceptedScopes;
    this.rawBody = details.rawBody ?? '';
  }
}

// =============================================================================
// INPUT VALIDATION + URL BUILDING
// =============================================================================

export function assertSlug(value: unknown, name: string): string {
  if (typeof value !== 'string' || !SLUG_RE.test(value)) {
    throw new Error(
      `${name} must be a Bitbucket slug (letters, digits, ".", "_", "-", "~") or a {uuid}; got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

/** `/repositories/{workspace}/{repo}` prefix, both segments validated and encoded. */
export function repoPath(workspace: string, repo: string): string {
  assertSlug(workspace, 'workspace');
  assertSlug(repo, 'repo');
  return `/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repo)}`;
}

/** Encode a `/`-separated repository path (file path) segment by segment. */
export function encodeRepoFilePath(path: string): string {
  const parts = path.split('/').filter((p) => p !== '');
  if (parts.length === 0) return '';
  if (parts.some((p) => p === '.' || p === '..')) throw new Error(`path must not contain "." or ".." segments (got ${JSON.stringify(path)}).`);
  return parts.map(encodeURIComponent).join('/');
}

export function buildApiUrl(path: string, params?: Record<string, QueryValue>): string {
  if (!path.startsWith('/')) throw new Error(`Bitbucket endpoint path must start with "/" (got ${JSON.stringify(path)}).`);
  if (/[?#\s\\]|\/\.\.?(\/|$)|\/\//.test(path)) {
    throw new Error(`Bitbucket endpoint path contains forbidden characters or dot segments: ${JSON.stringify(path)}. Query values belong in params.`);
  }
  let url = `${API_BASE}${path}`;
  if (params) {
    const sp = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) for (const v of value) sp.append(key, String(v));
      else sp.append(key, String(value));
    }
    const qs = sp.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

// =============================================================================
// ERROR MAPPING
// =============================================================================

interface ParsedBody {
  message?: string;
  detail?: string;
  fields: Record<string, unknown>;
  other?: string;
}

/** Parse Bitbucket's `{type:"error", error:{message, detail, fields}}` envelope. */
export function parseErrorBody(text: string): ParsedBody {
  const empty: ParsedBody = { fields: {} };
  if (!text) return empty;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON (HTML/plain text from the edge): the raw text is the detail.
    return { ...empty, other: text };
  }
  if (json === null || typeof json !== 'object') return { ...empty, other: text };
  const b = json as Record<string, unknown>;
  const err = b.error;
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    return {
      message: typeof e.message === 'string' ? e.message : undefined,
      detail: typeof e.detail === 'string' ? e.detail : e.detail === undefined ? undefined : JSON.stringify(e.detail),
      fields: e.fields && typeof e.fields === 'object' ? (e.fields as Record<string, unknown>) : {},
    };
  }
  return { ...empty, other: text };
}

function formatDetail(p: ParsedBody): string {
  const parts: string[] = [];
  if (p.message) parts.push(p.message);
  if (p.detail) parts.push(`detail: ${p.detail}`);
  if (Object.keys(p.fields).length > 0) parts.push(`fields: ${JSON.stringify(p.fields)}`);
  if (p.other) parts.push(p.other);
  return parts.length > 0 ? parts.join(' | ') : 'no error detail returned';
}

export function describeHttpError(
  status: number,
  text: string,
  headers: { get(name: string): string | null },
): BitbucketApiError {
  const parsed = parseErrorBody(text);
  const detail = formatDetail(parsed);
  const acceptedScopes = headers.get('x-accepted-oauth-scopes') ?? undefined;
  const base = { status, detail: parsed.detail ?? parsed.message, fields: parsed.fields, rawBody: text, acceptedScopes };
  switch (status) {
    case 401:
      return new BitbucketApiError(`${AUTH_FAILED_MESSAGE} Bitbucket said: ${detail}`, base);
    case 403: {
      const scopeHint = acceptedScopes
        ? ` Scopes accepted by this endpoint (x-accepted-oauth-scopes): ${acceptedScopes}. Enable one of them on the OAuth consumer, then reconnect the account.`
        : ' A missing OAuth consumer scope is also possible (Bitbucket did not name one).';
      return new BitbucketApiError(
        `Bitbucket API error 403: forbidden — the connected account lacks permission for this operation.${scopeHint} Bitbucket said: ${detail}`,
        base,
      );
    }
    case 404:
      return new BitbucketApiError(
        `Bitbucket API error 404: not found (or no permission to see it — Bitbucket does not distinguish). Check workspace and repo slugs. Bitbucket said: ${detail}`,
        base,
      );
    case 410:
      return new BitbucketApiError(
        `Bitbucket API error 410: this functionality has been retired by Atlassian (not a transient error, do not retry). Bitbucket said: ${detail}`,
        base,
      );
    case 429: {
      const retryAfter = headers.get('retry-after') ?? undefined;
      return new BitbucketApiError(
        `Bitbucket API error 429: rate limit exceeded. Retry-After: ${retryAfter ?? 'not provided'}${retryAfter ? ' seconds' : ''}. Not retried automatically — wait before calling again. Bitbucket said: ${detail}`,
        { ...base, retryAfter },
      );
    }
    default:
      return new BitbucketApiError(`Bitbucket API error ${status}: ${detail}`, base);
  }
}

// =============================================================================
// AUTH
// =============================================================================

export async function getSecrets(context: ToolContext): Promise<BitbucketSecrets> {
  return (await context.getUserSecrets()) as BitbucketSecrets;
}

/**
 * Workspace a call targets. Rule: explicit `workspace` argument, else the
 * BITBUCKET_WORKSPACE pinned in the connection, else an error — NEVER a guess
 * (a user can belong to several workspaces).
 */
export function selectWorkspace(explicit: string | undefined, pinned: string | undefined): string {
  const ws = explicit?.trim() || pinned?.trim();
  if (!ws) {
    throw new Error(
      'workspace is required: pass `workspace` (the slug in bitbucket.org/<workspace>/<repo>) or pin a default workspace in the app settings (BITBUCKET_WORKSPACE). Use get-workspace-context to list the workspaces you can reach.',
    );
  }
  return assertSlug(ws, 'workspace');
}

export async function resolveWorkspace(context: ToolContext, explicit?: string): Promise<string> {
  const secrets = await getSecrets(context);
  return selectWorkspace(explicit, secrets.BITBUCKET_WORKSPACE);
}

// =============================================================================
// CLIENT
// =============================================================================

export async function bitbucketRequest(
  context: ToolContext,
  endpoint: string,
  options: BitbucketRequestOptions = {},
): Promise<BitbucketResult> {
  const { method = 'GET', params, body, form, raw = false, headers: extra } = options;
  if (body !== undefined && form !== undefined) throw new Error('bitbucketRequest: body and form are mutually exclusive.');

  const secrets = await getSecrets(context);
  if (!secrets.ACCESS_TOKEN) throw new Error(MISSING_TOKEN_MESSAGE);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${secrets.ACCESS_TOKEN}`,
    Accept: raw ? '*/*' : 'application/json',
    ...extra,
  };
  let payload: string | FormData | undefined;
  if (form !== undefined) {
    // Content-Type with the multipart boundary is set by fetch.
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const response = await fetch(buildApiUrl(endpoint, params), { method, headers, body: payload, redirect: 'manual' });
  const buf = Buffer.from(await response.arrayBuffer());
  const text = buf.toString('utf8');
  const bytesBase64 = raw === 'base64' ? buf.toString('base64') : '';
  const location = response.headers.get('location') ?? undefined;
  const contentType = response.headers.get('content-type') ?? undefined;

  // 3xx on GET src = LFS redirect: surface it, never follow into another host with our token.
  if (response.status >= 300 && response.status < 400) {
    return { data: null, status: response.status, location, contentType };
  }
  if (!response.ok) throw describeHttpError(response.status, text, response.headers);

  if (raw === 'base64') return { data: bytesBase64, status: response.status, location, contentType };
  if (raw) return { data: text, status: response.status, location, contentType };
  if (text.trim() === '') return { data: null, status: response.status, location, contentType };
  try {
    return { data: JSON.parse(text), status: response.status, location, contentType };
  } catch {
    throw new Error(`Bitbucket ${method} ${endpoint} returned a non-JSON response (HTTP ${response.status}).`);
  }
}

/** Tool-facing wrapper: parsed body, or `{success: true, status}` for an empty response. */
export async function bitbucket(
  context: ToolContext,
  endpoint: string,
  options: BitbucketRequestOptions = {},
): Promise<unknown> {
  const { data, status } = await bitbucketRequest(context, endpoint, options);
  return data === null ? { success: true, status } : data;
}

// =============================================================================
// RESPONSE CURATION (Bitbucket payloads are dominated by HATEOAS `links`)
// =============================================================================

/** Drop `links` objects and avatar noise recursively; everything else is verbatim. */
export function slim(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(slim);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'links') continue;
      out[k] = slim(v);
    }
    // Keep the human URL, the only link an agent needs to hand to a user.
    const links = (value as Record<string, unknown>).links as { html?: { href?: string } } | undefined;
    if (links?.html?.href) out.html_url = links.html.href;
    return out;
  }
  return value;
}

export interface PageArgs {
  page?: number;
  pagelen?: number;
}

/** GET a Bitbucket paginated collection and return `{values, page, pagelen, size?, has_next_page}`. */
export async function bitbucketPage(
  context: ToolContext,
  endpoint: string,
  args: PageArgs,
  params: Record<string, QueryValue> = {},
): Promise<unknown> {
  const { data } = await bitbucketRequest(context, endpoint, { params: { ...params, page: args.page, pagelen: args.pagelen } });
  const d = data as { values?: unknown[]; page?: number; pagelen?: number; size?: number; next?: string } | null;
  if (!d || !Array.isArray(d.values)) throw new Error(`Bitbucket GET ${endpoint} did not return a paginated collection.`);
  return {
    values: slim(d.values),
    page: d.page ?? args.page ?? 1,
    pagelen: d.pagelen ?? args.pagelen,
    size: d.size,
    has_next_page: typeof d.next === 'string' && d.next.length > 0,
  };
}
