/**
 * Confluence Cloud client (Atlassian OAuth 2.0 3LO)
 *
 * Reuses the Atlassian shared layer laid down by mca.atlassian.jira (see mcas/mca.atlassian.jira/README.md
 * "Atlassian shared layer"): accessible-resources → cloudId, per-call `site` argument +
 * pinned site extra field, 401/403/429 mapping, no retries, no fallbacks.
 * Differences from Jira (and nothing else):
 *   - gateway product segment is `ex/confluence`;
 *   - TWO live REST APIs live on the same gateway host and are selected per call:
 *       v2  https://api.atlassian.com/ex/confluence/{cloudId}/wiki/api/v2     (current)
 *       v1  https://api.atlassian.com/ex/confluence/{cloudId}/wiki/rest/api   (only where v2 lacks the capability)
 *   - error bodies are Confluence's, not Jira's (see `parseErrorBody`);
 *   - 409 (version conflict) gets its own actionable message;
 *   - v2 cursor pagination: the next cursor is lifted out of `_links.next` into `nextCursor`.
 *
 * Cloud API calls NEVER hit the site domain (https://acme.atlassian.net/wiki/...). With an
 * OAuth 2.0 (3LO) token they go through the gateway. `buildApiUrl` is the ONE place that builds URLs.
 */

import { createHash } from 'node:crypto';
import type { ToolContext } from '@teros/mca-sdk';

// =============================================================================
// TYPES
// =============================================================================

export interface ConfluenceSecrets {
  ACCESS_TOKEN?: string;
  REFRESH_TOKEN?: string;
  /** Optional extra field (manifest `extraFields`): pins the connection to one site. */
  CONFLUENCE_SITE?: string;
}

export type QueryValue = string | number | boolean | undefined | null | ReadonlyArray<string | number>;

/** Which Confluence REST API a call targets (both live on the same gateway host). */
export type ApiFamily = 'v2' | 'v1';

export interface AtlassianSite {
  id: string;
  url: string;
  name: string;
  scopes: string[];
  avatarUrl?: string;
}

export interface ConfluenceRequestOptions {
  /** API generation; default `v2`. `v1` is used ONLY where v2 has no equivalent (search, labels write, attachment upload, users). */
  api?: ApiFamily;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Query parameters. undefined/null dropped; arrays are sent as repeated keys. */
  params?: Record<string, QueryValue>;
  /** JSON body. */
  body?: unknown;
  /** Multipart body (attachment upload). Mutually exclusive with `body`. */
  form?: FormData;
  /** Extra headers. */
  headers?: Record<string, string>;
  /** Site override: cloudId, site URL, host or name. Falls back to CONFLUENCE_SITE then the only site. */
  site?: string;
}

export interface ConfluenceResult {
  /** Parsed JSON body, or `null` for an empty body (204). */
  data: unknown;
  status: number;
}

// =============================================================================
// CONSTANTS
// =============================================================================

export const API_HOST = 'https://api.atlassian.com';
export const ACCESSIBLE_RESOURCES_URL = `${API_HOST}/oauth/token/accessible-resources`;

const FAMILY_PATH: Record<ApiFamily, string> = {
  v2: '/wiki/api/v2',
  v1: '/wiki/rest/api',
};

export const MISSING_TOKEN_MESSAGE =
  'AUTH_REQUIRED: Atlassian account not connected. Connect your Atlassian account (OAuth) in the app settings.';

export const AUTH_FAILED_MESSAGE =
  'Atlassian authentication failed (401): the access token is invalid, expired or revoked, or the app was not granted the scope this call needs. ' +
  'Reconnect your Atlassian account (re-authorize the app) in the app settings.';

const SITE_CACHE_TTL_MS = 5 * 60 * 1000;

// =============================================================================
// ERRORS
// =============================================================================

/** Error carrying the structured Atlassian/Confluence failure so callers can inspect it. */
export class ConfluenceApiError extends Error {
  readonly status: number;
  /** Messages extracted verbatim from the body (Confluence v1 `message`/`data.errors`, v2 `errors[].title/detail`). */
  readonly errorMessages: string[];
  readonly retryAfter?: string;
  readonly rawBody: string;

  constructor(
    message: string,
    details: { status: number; errorMessages?: string[]; retryAfter?: string; rawBody?: string },
  ) {
    super(message);
    this.name = 'ConfluenceApiError';
    this.status = details.status;
    this.errorMessages = details.errorMessages ?? [];
    this.retryAfter = details.retryAfter;
    this.rawBody = details.rawBody ?? '';
  }
}

// =============================================================================
// URL BUILDING (the single place for both API generations)
// =============================================================================

/** Gateway base URL for one site and API generation. */
export function apiBase(cloudId: string, api: ApiFamily = 'v2'): string {
  if (!cloudId) throw new Error('cloudId is required to build a Confluence API URL.');
  return `${API_HOST}/ex/confluence/${encodeURIComponent(cloudId)}${FAMILY_PATH[api]}`;
}

/** Absolute URL for an endpoint path plus optional query params. */
export function buildApiUrl(
  cloudId: string,
  api: ApiFamily,
  path: string,
  params?: Record<string, QueryValue>,
): string {
  if (!path.startsWith('/')) throw new Error(`Confluence endpoint path must start with "/" (got ${JSON.stringify(path)}).`);
  let url = `${apiBase(cloudId, api)}${path}`;
  if (params) {
    const sp = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        for (const v of value) sp.append(key, String(v));
      } else {
        sp.append(key, String(value));
      }
    }
    const qs = sp.toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

// =============================================================================
// ERROR MAPPING
// =============================================================================

interface ParsedConfluenceBody {
  messages: string[];
  other?: string;
}

/**
 * Parse Confluence error bodies, keeping Atlassian's own text verbatim:
 *   v2:  {errors:[{status, code, title, detail}]}
 *   v1:  {statusCode, message, reason, data:{errors:[{message:{key,translation}, args}]}}  (CQL syntax errors live here)
 *   gateway: {code, message}
 * Anything else (HTML, text) is kept raw.
 */
export function parseErrorBody(text: string): ParsedConfluenceBody {
  if (!text) return { messages: [] };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON (HTML gateway page, plain text): the raw text is the detail.
    return { messages: [], other: text };
  }
  if (json === null || typeof json !== 'object') return { messages: [], other: text };
  const b = json as Record<string, unknown>;
  const messages: string[] = [];

  if (Array.isArray(b.errors)) {
    for (const e of b.errors as unknown[]) {
      if (e && typeof e === 'object') {
        const o = e as Record<string, unknown>;
        const parts = [o.title, o.detail].filter((x): x is string => typeof x === 'string' && x !== '');
        if (parts.length > 0) {
          messages.push(parts.join(': '));
          continue;
        }
        const m = o.message;
        if (typeof m === 'string') messages.push(m);
        else if (m && typeof m === 'object' && typeof (m as Record<string, unknown>).translation === 'string') {
          messages.push((m as Record<string, string>).translation);
        } else messages.push(JSON.stringify(e));
      } else messages.push(String(e));
    }
  }
  const data = b.data;
  if (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).errors)) {
    for (const e of (data as { errors: unknown[] }).errors) {
      if (e && typeof e === 'object') {
        const m = (e as Record<string, unknown>).message;
        if (typeof m === 'string') messages.push(m);
        else if (m && typeof m === 'object' && typeof (m as Record<string, unknown>).translation === 'string') {
          messages.push((m as Record<string, string>).translation);
        } else messages.push(JSON.stringify(e));
      }
    }
  }
  if (typeof b.message === 'string' && b.message !== '' && !messages.includes(b.message)) messages.unshift(b.message);
  if (typeof b.reason === 'string' && b.reason !== '' && !messages.includes(b.reason)) messages.push(b.reason);

  if (messages.length === 0) return { messages, other: text };
  return { messages };
}

function formatDetail(p: ParsedConfluenceBody): string {
  const parts: string[] = [];
  if (p.messages.length > 0) parts.push(p.messages.join(' | '));
  if (p.other) parts.push(p.other);
  return parts.length > 0 ? parts.join(' | ') : 'no error detail returned';
}

/** Scope named by Atlassian, from the WWW-Authenticate header or the body message. */
export function extractScope(header: string | null, text: string): string | undefined {
  if (header) {
    const m = /scope="([^"]+)"/i.exec(header);
    if (m) return m[1];
  }
  const m = /scopes?\s*[:=]?\s*["']?([a-z]+:[\w.:\-]+(?:[ ,]+[a-z]+:[\w.:\-]+)*)/i.exec(text);
  return m ? m[1] : undefined;
}

export function describeHttpError(
  status: number,
  text: string,
  headers: { get(name: string): string | null },
): ConfluenceApiError {
  const parsed = parseErrorBody(text);
  const detail = formatDetail(parsed);
  const base = { status, errorMessages: parsed.messages, rawBody: text };
  switch (status) {
    case 401:
      return new ConfluenceApiError(`${AUTH_FAILED_MESSAGE} Atlassian said: ${detail}`, base);
    case 403: {
      const scope = extractScope(headers.get('www-authenticate'), text);
      const scopeHint = scope
        ? ` Missing OAuth scope named by Atlassian: ${scope}. Add it to the OAuth app, then reconnect the account.`
        : ' If the account should be allowed, a missing OAuth scope is also possible (Atlassian did not name one).';
      return new ConfluenceApiError(
        `Confluence API error 403: forbidden — the connected account lacks permission for this operation (space/page permission, or restrictions on the page).${scopeHint} Atlassian said: ${detail}`,
        base,
      );
    }
    case 404:
      return new ConfluenceApiError(
        `Confluence API error 404: not found (or you have no permission to see it — Confluence does not distinguish; also returned for trashed/draft content when the status filter excludes it). Atlassian said: ${detail}`,
        base,
      );
    case 409:
      return new ConfluenceApiError(
        `Confluence API error 409: conflict — typically a stale version number (someone edited the content after you read it; re-read it and retry on top of the new version), or a title that already exists in the space. Atlassian said: ${detail}`,
        base,
      );
    case 429: {
      const retryAfter = headers.get('retry-after') ?? undefined;
      return new ConfluenceApiError(
        `Confluence API error 429: rate limit exceeded. Retry-After: ${retryAfter ?? 'not provided'}${
          retryAfter ? ' seconds' : ''
        }. Not retried automatically — wait before calling again. Atlassian said: ${detail}`,
        { ...base, retryAfter },
      );
    }
    default:
      return new ConfluenceApiError(`Confluence API error ${status}: ${detail}`, base);
  }
}

// =============================================================================
// AUTH / SITES (shared Atlassian layer — same logic as mca.atlassian.jira)
// =============================================================================

/** Access token of the connected account. Throws AUTH_REQUIRED when missing. */
export async function getAccessToken(context: ToolContext): Promise<string> {
  const secrets = (await context.getUserSecrets()) as ConfluenceSecrets;
  if (!secrets.ACCESS_TOKEN) throw new Error(MISSING_TOKEN_MESSAGE);
  return secrets.ACCESS_TOKEN;
}

const siteCache = new Map<string, { at: number; sites: AtlassianSite[] }>();

/** Cache key: hash of the token, so one container serving several users never mixes site lists. */
function cacheKey(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Clear the accessible-resources cache (tests, or after a site-related failure). */
export function clearSiteCache(): void {
  siteCache.clear();
}

/**
 * List the Atlassian sites the token can reach
 * (GET /oauth/token/accessible-resources), keeping only sites that carry at
 * least one Confluence scope — the same endpoint also lists Jira sites.
 * Cached 5 minutes per token.
 */
export async function listAccessibleSites(token: string): Promise<AtlassianSite[]> {
  const key = cacheKey(token);
  const hit = siteCache.get(key);
  if (hit && Date.now() - hit.at < SITE_CACHE_TTL_MS) return hit.sites;

  const response = await fetch(ACCESSIBLE_RESOURCES_URL, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  const text = await response.text();
  if (!response.ok) throw describeHttpError(response.status, text, response.headers);

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Atlassian accessible-resources returned a non-JSON response (HTTP ${response.status}).`);
  }
  if (!Array.isArray(raw)) throw new Error('Atlassian accessible-resources returned an unexpected response shape (expected an array).');

  const sites: AtlassianSite[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    if (typeof r?.id !== 'string' || typeof r?.url !== 'string') continue;
    const scopes = Array.isArray(r.scopes) ? r.scopes.map(String) : [];
    // Empty scopes array = Atlassian did not report scopes: keep the site (no guessing it away).
    if (scopes.length > 0 && !scopes.some((s) => s.includes('confluence'))) continue;
    sites.push({
      id: r.id,
      url: r.url,
      name: typeof r.name === 'string' ? r.name : r.url,
      scopes,
      avatarUrl: typeof r.avatarUrl === 'string' ? r.avatarUrl : undefined,
    });
  }
  siteCache.set(key, { at: Date.now(), sites });
  return sites;
}

/** Normalise a site reference to a comparable lowercase host/name/id. */
function normalizeSiteRef(ref: string): string {
  const s = ref.trim().toLowerCase();
  return s.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

export function describeSites(sites: AtlassianSite[]): string {
  return sites.map((s) => `${s.name} (${s.url}, cloudId ${s.id})`).join('; ');
}

/**
 * Pick the site a call targets. Rule (identical to Jira):
 *   1. explicit `site` argument (cloudId, site URL/host, or exact site name);
 *   2. else the pinned CONFLUENCE_SITE extra field of the connection;
 *   3. else the only site the token can reach;
 *   4. else an error listing the sites — NEVER a guess.
 */
export function selectSite(sites: AtlassianSite[], explicit?: string, pinned?: string): AtlassianSite {
  if (sites.length === 0) {
    throw new Error(
      'NO_SITES: the connected Atlassian account has no accessible Confluence site for this app. ' +
        'Reconnect and approve a site on the consent screen, or check that the account has Confluence access.',
    );
  }
  const ref = explicit?.trim() || pinned?.trim();
  if (ref) {
    const want = normalizeSiteRef(ref);
    const found = sites.find(
      (s) => s.id.toLowerCase() === want || normalizeSiteRef(s.url) === want || s.name.toLowerCase() === want,
    );
    if (!found) {
      throw new Error(
        `Confluence site ${JSON.stringify(ref)} is not accessible with this connection (${explicit ? 'from the site argument' : 'from the pinned CONFLUENCE_SITE field'}). Accessible sites: ${describeSites(sites)}.`,
      );
    }
    return found;
  }
  if (sites.length === 1) return sites[0];
  throw new Error(
    `Several Confluence sites are accessible and none was selected: ${describeSites(sites)}. ` +
      'Pass the `site` argument (site URL, host or cloudId) on this call, or pin one in the app settings (CONFLUENCE_SITE).',
  );
}

/** Resolve token + site for a call. */
export async function resolveSite(
  context: ToolContext,
  explicit?: string,
): Promise<{ token: string; site: AtlassianSite }> {
  const secrets = (await context.getUserSecrets()) as ConfluenceSecrets;
  if (!secrets.ACCESS_TOKEN) throw new Error(MISSING_TOKEN_MESSAGE);
  const sites = await listAccessibleSites(secrets.ACCESS_TOKEN);
  return { token: secrets.ACCESS_TOKEN, site: selectSite(sites, explicit, secrets.CONFLUENCE_SITE) };
}

// =============================================================================
// CLIENT
// =============================================================================

/**
 * Cursor of the next page: Confluence v2 (and v1 search) return `_links.next` as a relative URL
 * carrying `cursor=…`. Absent `_links.next` = last page. Never invented.
 */
export function extractNextCursor(data: unknown): string | undefined {
  if (data === null || typeof data !== 'object') return undefined;
  const links = (data as Record<string, unknown>)._links;
  if (links === null || typeof links !== 'object') return undefined;
  const next = (links as Record<string, unknown>).next;
  if (typeof next !== 'string') return undefined;
  const q = next.indexOf('?');
  if (q < 0) return undefined;
  return new URLSearchParams(next.slice(q + 1)).get('cursor') ?? undefined;
}

export async function confluenceRequest(
  context: ToolContext,
  endpoint: string,
  options: ConfluenceRequestOptions = {},
): Promise<ConfluenceResult> {
  const { api = 'v2', method = 'GET', params, body, form, headers: extra, site } = options;
  if (body !== undefined && form !== undefined) throw new Error('confluenceRequest: body and form are mutually exclusive.');

  const { token, site: target } = await resolveSite(context, site);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    ...extra,
  };
  let payload: string | FormData | undefined;
  if (form !== undefined) {
    // Content-Type (with the multipart boundary) is set by fetch. Confluence blocks multipart
    // requests without this XSRF opt-out header ("nocheck" is the value its docs prescribe).
    payload = form;
    headers['X-Atlassian-Token'] = 'nocheck';
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  const response = await fetch(buildApiUrl(target.id, api, endpoint, params), { method, headers, body: payload });
  const text = await response.text();
  if (!response.ok) throw describeHttpError(response.status, text, response.headers);

  if (text.trim() === '') return { data: null, status: response.status };
  try {
    return { data: JSON.parse(text), status: response.status };
  } catch {
    throw new Error(`Confluence ${method} ${endpoint} returned a non-JSON response (HTTP ${response.status}).`);
  }
}

/**
 * Tool-facing wrapper: returns the parsed body, or `{success: true, status}` for an empty (204)
 * response so the agent sees an explicit confirmation. Paginated bodies get a convenience
 * `nextCursor` (taken from `_links.next`) next to the untouched original.
 */
export async function confluence(
  context: ToolContext,
  endpoint: string,
  options: ConfluenceRequestOptions = {},
): Promise<unknown> {
  const { data, status } = await confluenceRequest(context, endpoint, options);
  if (data === null) return { success: true, status };
  const nextCursor = extractNextCursor(data);
  if (nextCursor !== undefined && typeof data === 'object' && !Array.isArray(data)) {
    return { ...(data as Record<string, unknown>), nextCursor };
  }
  return data;
}

/** Validate credentials + site with the cheapest authenticated call (v1 current user; v2 has no "me"). */
export async function validateCredentials(context: ToolContext, site?: string): Promise<unknown> {
  return confluence(context, '/user/current', { api: 'v1', site });
}
