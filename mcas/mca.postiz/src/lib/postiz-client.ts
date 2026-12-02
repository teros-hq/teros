/**
 * Postiz Public API client.
 *
 * - Base URL comes from the user secret `POSTIZ_BASE_URL`; when absent it
 *   defaults to the Postiz cloud API (`https://api.postiz.com`). The URL is
 *   validated (http/https only) before use — the user provides it, so it is
 *   the one caller-controlled destination (validated, never built from
 *   tool arguments).
 * - Auth via the raw `Authorization` header — Postiz matches the API key
 *   against the header value as-is (NO `Bearer` prefix; a prefix would make
 *   every request 401). The key never appears in URLs or logs.
 * - Only idempotent GET requests are retried on transient failures (403 rate
 *   limit / 5xx) with exponential backoff + jitter, honoring `Retry-After`.
 *   Mutations (POST/PUT/DELETE) and AUTH_INVALID / BAD_REQUEST never retry.
 * - Caller cancellation (an aborted `options.signal`) propagates immediately
 *   and is never retried. The per-request timeout is enforced independently
 *   via `AbortSignal.any`, so it still fires even when the caller always
 *   supplies a (never-aborting) signal.
 */

import type { ToolContext } from '@teros/mca-sdk';
import { classifyPostizError, PostizError } from './errors';
import { requireBaseUrl } from './validation';

export const DEFAULT_POSTIZ_BASE_URL = 'https://api.postiz.com';
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_RETRIES = 2;
const RETRY_AFTER_CAP_MS = 30_000;

export interface PostizConfig {
  apiKey: string;
  baseUrl: string;
}

/**
 * Resolve the user's Postiz credentials from user secrets (lazy — fetched per
 * call, never cached at module scope). Tolerates lower/upper case key names.
 * Throws a typed AUTH_INVALID error when the key is missing so the
 * LLM/AuthPanel can react.
 */
export async function resolveConfig(context: ToolContext): Promise<PostizConfig> {
  let userSecrets: Record<string, string> | null;
  try {
    userSecrets = await context.getUserSecrets();
  } catch (err) {
    // A transient failure of the secrets backend is NOT "no key configured" —
    // surfacing AUTH_INVALID would wrongly tell the user to add a key they have.
    throw new PostizError(
      'DEPENDENCY_UNAVAILABLE',
      `Could not read user secrets: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }
  const pick = (...names: string[]) => {
    for (const name of names) {
      const value = userSecrets?.[name];
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    return undefined;
  };
  const apiKey = pick('POSTIZ_API_KEY', 'postiz_api_key');
  if (!apiKey) {
    throw new PostizError(
      'AUTH_INVALID',
      'No Postiz API key configured. Add POSTIZ_API_KEY in this app\'s user secrets (Postiz → Settings → API).',
    );
  }
  const rawBase = pick('POSTIZ_BASE_URL', 'postiz_base_url') ?? DEFAULT_POSTIZ_BASE_URL;
  return { apiKey, baseUrl: requireBaseUrl(rawBase) };
}

export interface PostizFetchOptions {
  config: PostizConfig;
  query?: Record<string, string | number | undefined>;
  /** JSON body (sets application/json). Mutually exclusive with `form`. */
  body?: unknown;
  /** Multipart body (uploads). Content-Type is set by fetch with the boundary. */
  form?: FormData;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  /** Injectable sleep for deterministic tests. Defaults to a real timer. */
  _sleep?: (ms: number) => Promise<void>;
}

function jitter(): number {
  return Math.round((Math.random() * 2 - 1) * 400); // ±400ms
}

function backoffMs(attempt: number): number {
  // attempt: 0 → ~0.8s, 1 → ~2s, 2 → ~5s (+ jitter)
  const base = [800, 2000, 5000][attempt] ?? 5000;
  return Math.max(0, base + jitter());
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A retryable error is a transient rate-limit (403) or an upstream outage (5xx). */
function isRetryable(err: PostizError): boolean {
  return err.code === 'RATE_LIMITED' || err.code === 'DEPENDENCY_UNAVAILABLE';
}

/**
 * Parse a `Retry-After` header — either a delay in seconds OR an HTTP-date
 * (RFC 7231) — into a millisecond delay clamped to `[0, RETRY_AFTER_CAP_MS]`.
 * Returns `undefined` when the header is absent/unparseable. Exported for tests.
 */
export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const raw = header.trim();
  if (raw === '') return undefined;

  // Form 1: delay-seconds.
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, RETRY_AFTER_CAP_MS);
  }

  // Form 2: HTTP-date (RFC 7231 IMF-fixdate) — clamp the computed delay to
  // [0, cap]. Gate on a letter (weekday/month/"GMT" always contain letters) so
  // `Date.parse` does not leniently turn malformed numerics like "-5" into a
  // bogus date.
  if (/[a-z]/i.test(raw)) {
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) {
      return Math.min(Math.max(0, dateMs - Date.now()), RETRY_AFTER_CAP_MS);
    }
  }

  return undefined;
}

/** Join the base URL with a `/public/v1`-relative path. Exported for tests. */
export function buildPostizUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

/**
 * Perform a request against the Postiz Public API and return the parsed JSON
 * body (or `undefined` for an empty 2xx). Throws a typed `PostizError` on any
 * non-2xx response.
 */
export async function postizFetch<T = unknown>(
  path: string,
  options: PostizFetchOptions,
): Promise<T> {
  const method = options.method ?? 'GET';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetries = method === 'GET' ? (options.maxRetries ?? DEFAULT_MAX_RETRIES) : 0;
  const sleep = options._sleep ?? realSleep;

  const url = new URL(buildPostizUrl(options.config.baseUrl, path));
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const isLast = attempt === maxRetries;
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
    // Combine our timeout with the caller's signal so the timeout still aborts
    // the request even when the caller always supplies its own (real) signal.
    const signal = options.signal
      ? AbortSignal.any([timeoutController.signal, options.signal])
      : timeoutController.signal;

    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          accept: 'application/json',
          Authorization: options.config.apiKey,
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : (options.form ?? undefined),
        signal,
      });
    } catch (err) {
      clearTimeout(timer);
      // Caller-initiated cancellation → propagate immediately, never retry.
      if (options.signal?.aborted) {
        throw err;
      }
      if (isLast) {
        throw new PostizError(
          'DEPENDENCY_UNAVAILABLE',
          err instanceof Error ? err.message : 'Network error contacting Postiz API',
        );
      }
      await sleep(backoffMs(attempt));
      continue;
    } finally {
      clearTimeout(timer);
    }

    if (res.ok) {
      if (res.status === 204) return undefined as T;
      const text = await res.text();
      if (text.trim() === '') return undefined as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new PostizError(
          'DEPENDENCY_UNAVAILABLE',
          `Postiz returned a non-JSON body: ${text.slice(0, 120)}`,
          res.status,
        );
      }
    }

    const body = await res.text();
    const error = classifyPostizError(res.status, body);

    if (isRetryable(error) && !isLast) {
      const retryAfter = parseRetryAfter(res.headers.get('retry-after'));
      await sleep(retryAfter ?? backoffMs(attempt));
      continue;
    }

    throw error;
  }

  // Unreachable: the loop either returns, throws, or exhausts on the last
  // attempt (which always throws). Satisfies the compiler's return analysis.
  throw new PostizError('DEPENDENCY_UNAVAILABLE', 'Postiz request exhausted retries');
}
