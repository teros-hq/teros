/**
 * Boundary validation for Postiz tool arguments — enforces what JSON Schema
 * cannot express (non-empty / non-whitespace strings, ISO dates, UUID-ish ids).
 * Errors are prefixed `[BAD_REQUEST]` so they read consistently with provider
 * errors and the LLM can react to the bracket.
 */

import { PostizError } from './errors';

function badRequest(message: string): PostizError {
  return new PostizError('BAD_REQUEST', message);
}

/** Require a non-empty, non-whitespace string. Returns the trimmed value. */
export function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw badRequest(`${field} is required and must be a non-empty string`);
  }
  return value.trim();
}

/** Optional string: undefined when absent, trimmed when present. */
export function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return requireNonEmpty(value, field);
}

/**
 * Require an ISO 8601 date(-time). Postiz accepts full ISO strings
 * (`IsDateString` from class-validator); we only verify it parses.
 */
export function requireIsoDate(value: unknown, field: string): string {
  const raw = requireNonEmpty(value, field);
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw badRequest(`${field} "${raw}" is not a valid ISO 8601 date`);
  }
  return raw;
}

/** Validate an optional ISO 8601 date(-time). */
export function optionalIsoDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return requireIsoDate(value, field);
}

/** Validate an optional positive integer within [min, max]. Returns undefined when absent. */
export function optionalInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`${field} must be an integer in [${min}, ${max}]`);
  }
  return value;
}

/** Validate that a base URL is a well-formed http(s) origin (+ optional path). */
export function requireBaseUrl(value: unknown): string {
  const raw = requireNonEmpty(value, 'POSTIZ_BASE_URL');
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw badRequest(`POSTIZ_BASE_URL "${raw}" is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badRequest(`POSTIZ_BASE_URL must be http(s), got "${url.protocol}"`);
  }
  // Keep an explicit path if the instance lives under one (rare), strip query/hash.
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}
