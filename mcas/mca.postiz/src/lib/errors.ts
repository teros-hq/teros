/**
 * Postiz error mapping.
 *
 * The MCA SDK only serializes `error.message` back to the LLM (the custom
 * `code`/`httpStatus` fields are lost in transport). Workaround (CLAUDE.md
 * §error-code-prefix): prepend `[CODE]` to the message so the model can parse
 * the bracket and decide to retry / reconnect / ask the user, while
 * `upstreamMessage` keeps the literal Postiz text for tests + debugging.
 */

export type PostizErrorCode =
  | 'AUTH_INVALID'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'BAD_REQUEST'
  | 'NOT_FOUND'
  | 'DEPENDENCY_UNAVAILABLE';

export class PostizError extends Error {
  readonly code: PostizErrorCode;
  readonly httpStatus?: number;
  /** The literal upstream message (without the `[CODE]` prefix). */
  readonly upstreamMessage: string;

  constructor(code: PostizErrorCode, upstreamMessage: string, httpStatus?: number) {
    super(`[${code}] ${upstreamMessage}`);
    this.name = 'PostizError';
    this.code = code;
    this.upstreamMessage = upstreamMessage;
    this.httpStatus = httpStatus;
  }
}

/** Common Postiz error body shapes: `{ msg }` (auth/upload) or `{ message, provider, name }` (post validation). */
interface PostizErrorBody {
  msg?: string;
  message?: string | string[];
  provider?: string;
  name?: string;
  statusCode?: number;
}

/**
 * Extract a human-readable message from a Postiz error body, falling back to a
 * truncated raw body when the shape is unexpected.
 */
export function extractPostizMessage(rawBody: string, httpStatus: number): string {
  let parsed: PostizErrorBody | undefined;
  try {
    parsed = JSON.parse(rawBody) as PostizErrorBody;
  } catch {
    parsed = undefined;
  }

  const parts: string[] = [];
  if (parsed?.provider) parts.push(parsed.provider);
  if (parsed?.name) parts.push(parsed.name);
  if (typeof parsed?.msg === 'string') parts.push(parsed.msg);
  if (typeof parsed?.message === 'string') parts.push(parsed.message);
  else if (Array.isArray(parsed?.message)) parts.push(parsed.message.join('; '));

  if (parts.length > 0) return parts.join(': ');

  const trimmed = rawBody.trim();
  return trimmed ? trimmed.slice(0, 200) : `Postiz API returned HTTP ${httpStatus}`;
}

/**
 * Map an HTTP status + raw error body to a typed PostizError. Pure — no I/O,
 * unit-testable.
 */
export function classifyPostizError(httpStatus: number, rawBody: string): PostizError {
  const message = extractPostizMessage(rawBody, httpStatus);

  if (httpStatus === 401) {
    return new PostizError('AUTH_INVALID', message || 'Invalid or missing Postiz API key', 401);
  }

  if (httpStatus === 403) {
    return new PostizError('RATE_LIMITED', message || 'Postiz rate limit reached', 403);
  }

  if (httpStatus === 402) {
    return new PostizError('QUOTA_EXCEEDED', message || 'Postiz plan limit reached', 402);
  }

  if (httpStatus === 404) {
    return new PostizError('NOT_FOUND', message || 'Resource not found', 404);
  }

  if (httpStatus === 400 || httpStatus === 422) {
    return new PostizError('BAD_REQUEST', message || 'Invalid request parameters', httpStatus);
  }

  return new PostizError(
    'DEPENDENCY_UNAVAILABLE',
    message || `Postiz API error (HTTP ${httpStatus})`,
    httpStatus,
  );
}
