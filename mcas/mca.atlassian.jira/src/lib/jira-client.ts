/**
 * Jira Cloud client (Atlassian OAuth 2.0 3LO)
 *
 * SHARED ATLASSIAN AUTH LAYER — the Confluence MCA reuses everything in the
 * "AUTH / SITES" section verbatim (see README "Atlassian shared layer").
 *
 * Cloud API calls NEVER hit the site domain (https://acme.atlassian.net). With an
 * OAuth 2.0 (3LO) token they go through the Atlassian gateway:
 *
 *   REST v3   https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3
 *   Agile     https://api.atlassian.com/ex/jira/{cloudId}/rest/agile/1.0
 *   Software  https://api.atlassian.com/ex/jira/{cloudId}/rest/software/1.0
 *             (token-paginated replacements of the deprecated Agile "issues in
 *              board/sprint/backlog" endpoints — same host, third namespace)
 *
 * `buildApiUrl` is the ONE place that builds those URLs.
 *
 * cloudId comes from GET https://api.atlassian.com/oauth/token/accessible-resources.
 * One token may reach several sites: see `resolveSite` for the selection rule.
 *
 * Errors: no retries, no fallbacks, no swallowed catches. Jira's bodies
 * `{errorMessages: string[], errors: {field: message}}` are returned verbatim.
 */

import { createHash } from 'node:crypto';
import type { ToolContext } from '@teros/mca-sdk';

// =============================================================================
// TYPES
// =============================================================================

export interface JiraSecrets {
  ACCESS_TOKEN?: string;
  REFRESH_TOKEN?: string;
  /** Optional extra field (manifest `extraFields`): pins the connection to one site. */
  JIRA_SITE?: string;
}

export type QueryValue = string | number | boolean | undefined | null | ReadonlyArray<string | number>;

/** Which Jira API namespace a call targets (all three live on the same gateway host). */
export type ApiFamily = 'rest' | 'agile' | 'software';

export interface AtlassianSite {
  id: string;
  url: string;
  name: string;
  scopes: string[];
  avatarUrl?: string;
}

export interface JiraRequestOptions {
  /** API namespace; default `rest` (REST v3). */
  api?: ApiFamily;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** Query parameters. undefined/null dropped; arrays are sent as repeated keys. */
  params?: Record<string, QueryValue>;
  /** JSON body. Any JSON value (Jira's add-watcher takes a bare JSON string). */
  body?: unknown;
  /** Multipart body (attachments). Mutually exclusive with `body`. */
  form?: FormData;
  /** Extra headers. */
  headers?: Record<string, string>;
  /** Site override: cloudId, site URL, host or name. Falls back to JIRA_SITE then the only site. */
  site?: string;
}

export interface JiraResult {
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
  rest: '/rest/api/3',
  agile: '/rest/agile/1.0',
  software: '/rest/software/1.0',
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

/** Error carrying the structured Atlassian/Jira failure so callers can inspect it. */
export class JiraApiError extends Error {
  readonly status: number;
  readonly errorMessages: string[];
  readonly fieldErrors: Record<string, string>;
  readonly retryAfter?: string;
  readonly rawBody: string;

  constructor(
    message: string,
    details: {
      status: number;
      errorMessages?: string[];
      fieldErrors?: Record<string, string>;
      retryAfter?: string;
      rawBody?: string;
    },
  ) {
    super(message);
    this.name = 'JiraApiError';
    this.status = details.status;
    this.errorMessages = details.errorMessages ?? [];
    this.fieldErrors = details.fieldErrors ?? {};
    this.retryAfter = details.retryAfter;
    this.rawBody = details.rawBody ?? '';
  }
}

// =============================================================================
// URL BUILDING (the single place for both namespaces)
// =============================================================================

/** Gateway base URL for one site and API namespace. */
export function apiBase(cloudId: string, api: ApiFamily = 'rest'): string {
  if (!cloudId) throw new Error('cloudId is required to build a Jira API URL.');
  return `${API_HOST}/ex/jira/${encodeURIComponent(cloudId)}${FAMILY_PATH[api]}`;
}

/** Absolute URL for an endpoint path plus optional query params. */
export function buildApiUrl(
  cloudId: string,
  api: ApiFamily,
  path: string,
  params?: Record<string, QueryValue>,
): string {
  if (!path.startsWith('/')) throw new Error(`Jira endpoint path must start with "/" (got ${JSON.stringify(path)}).`);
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

interface ParsedJiraBody {
  errorMessages: string[];
  fieldErrors: Record<string, string>;
  other?: string;
}

/** Parse Jira's `{errorMessages, errors}` (and Atlassian gateway `{message}`) shapes. */
export function parseErrorBody(text: string): ParsedJiraBody {
  const empty: ParsedJiraBody = { errorMessages: [], fieldErrors: {} };
  if (!text) return empty;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON (HTML gateway page, plain text): the raw text is the detail.
    return { ...empty, other: text };
  }
  if (json === null || typeof json !== 'object') return { ...empty, other: text };
  const b = json as Record<string, unknown>;
  const errorMessages = Array.isArray(b.errorMessages) ? b.errorMessages.map(String) : [];
  const fieldErrors: Record<string, string> = {};
  if (b.errors && typeof b.errors === 'object' && !Array.isArray(b.errors)) {
    for (const [k, v] of Object.entries(b.errors as Record<string, unknown>)) fieldErrors[k] = String(v);
  }
  let other: string | undefined;
  if (errorMessages.length === 0 && Object.keys(fieldErrors).length === 0) {
    // Gateway shape ({code, message}) or anything else: keep it verbatim.
    other = typeof b.message === 'string' ? b.message : text;
  }
  return { errorMessages, fieldErrors, other };
}

function formatDetail(p: ParsedJiraBody): string {
  const parts: string[] = [];
  if (p.errorMessages.length > 0) parts.push(`errorMessages: ${JSON.stringify(p.errorMessages)}`);
  if (Object.keys(p.fieldErrors).length > 0) parts.push(`errors (per field): ${JSON.stringify(p.fieldErrors)}`);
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
): JiraApiError {
  const parsed = parseErrorBody(text);
  const detail = formatDetail(parsed);
  const base = { status, errorMessages: parsed.errorMessages, fieldErrors: parsed.fieldErrors, rawBody: text };
  switch (status) {
    case 401: {
      return new JiraApiError(`${AUTH_FAILED_MESSAGE} Atlassian said: ${detail}`, base);
    }
    case 403: {
      const scope = extractScope(headers.get('www-authenticate'), text);
      const scopeHint = scope
        ? ` Missing OAuth scope named by Atlassian: ${scope}. Add it to the OAuth app, then reconnect the account.`
        : ' If the account should be allowed, a missing OAuth scope is also possible (Atlassian did not name one).';
      return new JiraApiError(
        `Jira API error 403: forbidden — the connected account lacks permission for this operation.${scopeHint} Atlassian said: ${detail}`,
        base,
      );
    }
    case 404:
      return new JiraApiError(
        `Jira API error 404: not found (or you have no permission to see it — Jira does not distinguish). Atlassian said: ${detail}`,
        base,
      );
    case 429: {
      const retryAfter = headers.get('retry-after') ?? undefined;
      return new JiraApiError(
        `Jira API error 429: rate limit exceeded. Retry-After: ${retryAfter ?? 'not provided'}${
          retryAfter ? ' seconds' : ''
        }. Not retried automatically — wait before calling again. Atlassian said: ${detail}`,
        { ...base, retryAfter },
      );
    }
    default:
      return new JiraApiError(`Jira API error ${status}: ${detail}`, base);
  }
}

// =============================================================================
// AUTH / SITES (shared Atlassian layer — reused by Confluence)
// =============================================================================

/** Access token of the connected account. Throws AUTH_REQUIRED when missing. */
export async function getAccessToken(context: ToolContext): Promise<string> {
  const secrets = (await context.getUserSecrets()) as JiraSecrets;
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
 * least one Jira scope — the same endpoint also lists Confluence sites.
 * Cached 5 minutes per token (the list only changes when the user re-consents).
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
    if (scopes.length > 0 && !scopes.some((s) => s.includes('jira'))) continue;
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
 * Pick the site a call targets. Rule (documented in the README):
 *   1. explicit `site` argument (cloudId, site URL/host, or exact site name);
 *   2. else the pinned JIRA_SITE extra field of the connection;
 *   3. else the only site the token can reach;
 *   4. else an error listing the sites — NEVER a guess.
 */
export function selectSite(sites: AtlassianSite[], explicit?: string, pinned?: string): AtlassianSite {
  if (sites.length === 0) {
    throw new Error(
      'NO_SITES: the connected Atlassian account has no accessible Jira site for this app. ' +
        'Reconnect and approve a site on the consent screen, or check that the account has Jira access.',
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
        `Jira site ${JSON.stringify(ref)} is not accessible with this connection (${explicit ? 'from the site argument' : 'from the pinned JIRA_SITE field'}). Accessible sites: ${describeSites(sites)}.`,
      );
    }
    return found;
  }
  if (sites.length === 1) return sites[0];
  throw new Error(
    `Several Jira sites are accessible and none was selected: ${describeSites(sites)}. ` +
      'Pass the `site` argument (site URL, host or cloudId) on this call, or pin one in the app settings (JIRA_SITE).',
  );
}

/** Resolve token + site for a call. */
export async function resolveSite(
  context: ToolContext,
  explicit?: string,
): Promise<{ token: string; site: AtlassianSite }> {
  const secrets = (await context.getUserSecrets()) as JiraSecrets;
  if (!secrets.ACCESS_TOKEN) throw new Error(MISSING_TOKEN_MESSAGE);
  const sites = await listAccessibleSites(secrets.ACCESS_TOKEN);
  return { token: secrets.ACCESS_TOKEN, site: selectSite(sites, explicit, secrets.JIRA_SITE) };
}

// =============================================================================
// CLIENT
// =============================================================================

export async function jiraRequest(
  context: ToolContext,
  endpoint: string,
  options: JiraRequestOptions = {},
): Promise<JiraResult> {
  const { api = 'rest', method = 'GET', params, body, form, headers: extra, site } = options;
  if (body !== undefined && form !== undefined) throw new Error('jiraRequest: body and form are mutually exclusive.');

  const { token, site: target } = await resolveSite(context, site);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    ...extra,
  };
  let payload: string | FormData | undefined;
  if (form !== undefined) {
    // Content-Type (with the multipart boundary) is set by fetch; Jira requires this XSRF opt-out header for uploads.
    payload = form;
    headers['X-Atlassian-Token'] = 'no-check';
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
    throw new Error(`Jira ${method} ${endpoint} returned a non-JSON response (HTTP ${response.status}).`);
  }
}

/**
 * Tool-facing wrapper: returns the parsed body, or `{success: true, status}`
 * for an empty (204) response so the agent sees an explicit confirmation.
 */
export async function jira(
  context: ToolContext,
  endpoint: string,
  options: JiraRequestOptions = {},
): Promise<unknown> {
  const { data, status } = await jiraRequest(context, endpoint, options);
  return data === null ? { success: true, status } : data;
}

/** Validate credentials + site with the cheapest authenticated call (GET /myself). */
export async function validateCredentials(context: ToolContext, site?: string): Promise<unknown> {
  return jira(context, '/myself', { site });
}
