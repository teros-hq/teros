/**
 * Error Catalog — centralized mapping from raw error patterns to
 * user-friendly messages with classification metadata.
 *
 * Used by backend (agent-loop, websocket handler) and frontend (fallback)
 * to ensure no raw technical error reaches the end user.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

import { isCloudEdition } from './edition'

export type ErrorType = 'llm' | 'tool' | 'session' | 'validation' | 'network' | 'unknown'

export interface ErrorPattern {
  id: string
  match: (err: { message: string; code?: string; name?: string; statusCode?: number }) => boolean
  errorType: ErrorType
  i18nKey: string
  defaultMessage: string
  recoverable: boolean
}

export interface NormalizedError {
  errorType: ErrorType
  userMessage: string
  i18nKey: string
  technicalMessage: string
  recoverable: boolean
  patternId: string
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function msgOrCode(err: { message: string; code?: string; name?: string }, pattern: RegExp): boolean {
  return (
    pattern.test(err.message) ||
    (err.code != null && pattern.test(err.code)) ||
    (err.name != null && pattern.test(err.name))
  )
}

// ---------------------------------------------------------------------------
// Catalog (first-match wins — most specific first)
// ---------------------------------------------------------------------------

export const ERROR_CATALOG: ErrorPattern[] = [
  // --- Turn ---
  {
    id: 'STEP_LIMIT',
    match: (e) => /^Step limit exceeded:/.test(e.message),
    errorType: 'session',
    i18nKey: 'errors.normalized.stepLimit',
    defaultMessage: 'El agente gastó todos los pasos de este turno y siguió llamando a herramientas, así que el turno se ha cortado. Si es una tarea, se retoma sola; en un chat, escríbele para que siga.',
    recoverable: true,
  },

  // --- Network / connectivity ---
  {
    id: 'MONGO_CONN_REFUSED',
    match: (e) => /ECONNREFUSED/i.test(e.message) && /27017/.test(e.message),
    errorType: 'network',
    i18nKey: 'errors.normalized.mongoConnectionRefused',
    defaultMessage: 'Estamos teniendo problemas de conexión con la base de datos. Por favor, intenta de nuevo en unos segundos.',
    recoverable: true,
  },
  {
    id: 'CONN_REFUSED',
    match: (e) => msgOrCode(e, /ECONNREFUSED/i),
    errorType: 'network',
    i18nKey: 'errors.normalized.connectionRefused',
    defaultMessage: 'No se puede conectar al servicio. Intenta de nuevo en unos segundos.',
    recoverable: true,
  },
  {
    id: 'CONN_RESET',
    match: (e) => msgOrCode(e, /ECONNRESET/i),
    errorType: 'network',
    i18nKey: 'errors.normalized.connectionReset',
    defaultMessage: 'La conexión se interrumpió. Intenta de nuevo.',
    recoverable: true,
  },
  {
    id: 'DNS_RESOLUTION',
    match: (e) => msgOrCode(e, /ENOTFOUND|EAI_AGAIN/i),
    errorType: 'network',
    i18nKey: 'errors.normalized.dnsResolution',
    defaultMessage: 'No se puede resolver la dirección del servicio. Verifica tu conexión.',
    recoverable: true,
  },
  {
    id: 'TIMEOUT',
    match: (e) => msgOrCode(e, /ETIMEDOUT|TimeoutError/i) || /\btimed?\s?out\b/i.test(e.message),
    errorType: 'network',
    i18nKey: 'errors.normalized.timeout',
    defaultMessage: 'La operación tardó demasiado. Intenta de nuevo.',
    recoverable: true,
  },

  // --- Auth / session ---
  {
    id: 'AUTH_EXPIRED',
    match: (e) =>
      /token.*(expired|invalid)|expired.*token|OAuth.*error|MCA_CALLBACK_TOKEN/i.test(e.message) ||
      e.statusCode === 401,
    errorType: 'session',
    i18nKey: 'errors.normalized.authExpired',
    defaultMessage: 'Tu sesión ha expirado. Reconéctate para continuar.',
    recoverable: false,
  },

  // --- Filesystem ---
  {
    id: 'PERMISSION_DENIED',
    match: (e) => msgOrCode(e, /EACCES|EPERM/i) || /\bforbidden\b/i.test(e.message),
    errorType: 'validation',
    i18nKey: 'errors.normalized.permissionDenied',
    defaultMessage: 'No tienes permisos para realizar esta acción.',
    recoverable: false,
  },
  {
    id: 'FILE_NOT_FOUND',
    match: (e) => msgOrCode(e, /ENOENT/i),
    errorType: 'validation',
    i18nKey: 'errors.normalized.fileNotFound',
    defaultMessage: 'No se encontró el archivo solicitado.',
    recoverable: false,
  },

  // --- Parsing ---
  {
    id: 'JSON_PARSE',
    match: (e) =>
      /SyntaxError|Unexpected token|JSON\.parse|JSON.*at position/i.test(e.message),
    errorType: 'validation',
    i18nKey: 'errors.normalized.jsonParse',
    defaultMessage: 'Error al procesar la respuesta. Intenta de nuevo.',
    recoverable: true,
  },

  // --- LLM ---
  {
    id: 'CONTEXT_WINDOW',
    match: (e) =>
      /prompt is too long|context_length|tokens\s*>/i.test(e.message) ||
      e.statusCode === 413,
    errorType: 'llm',
    i18nKey: 'errors.normalized.contextWindow',
    defaultMessage: 'La conversación es demasiado larga. Se activará compactación automática.',
    recoverable: true,
  },
  {
    id: 'RATE_LIMIT',
    match: (e) => /rate.?limit/i.test(e.message) || e.statusCode === 429,
    errorType: 'llm',
    i18nKey: 'errors.normalized.rateLimit',
    defaultMessage: 'Límite de uso alcanzado. Intenta en unos minutos.',
    recoverable: true,
  },
  {
    id: 'LLM_SERVER_ERROR',
    match: (e) =>
      (e.statusCode != null && e.statusCode >= 500) ||
      /server error|internal.*error.*5\d{2}/i.test(e.message),
    errorType: 'llm',
    i18nKey: 'errors.normalized.llmServerError',
    defaultMessage: 'El servicio de IA no está disponible temporalmente. Intenta de nuevo.',
    recoverable: true,
  },

  // --- Tool ---
  {
    id: 'TOOL_UNAVAILABLE',
    match: (e) =>
      /tool.?not.?found|NOT_READY|MCA.*not available|mca.*crashed/i.test(e.message),
    errorType: 'tool',
    i18nKey: 'errors.normalized.toolUnavailable',
    defaultMessage: 'La herramienta no está disponible en este momento. Intenta de nuevo.',
    recoverable: true,
  },

  {
    id: 'NO_INSTANCE_MODEL',
    match: (e) => /No model is connected to this Teros yet/.test(e.message),
    errorType: 'validation',
    i18nKey: 'onboarding.noInstanceModel',
    defaultMessage: 'No model is connected to this Teros yet. Ask the person who runs it to connect one.',
    recoverable: false,
  },

  {
    id: 'NO_MODEL_FOR_ADMIN',
    match: (e) => /^No model is connected to this Teros\. Open Providers/.test(e.message),
    errorType: 'validation',
    i18nKey: 'onboarding.noModelForAdmin',
    defaultMessage: 'No model is connected to this Teros. Open Providers to connect one, or to set one as the default.',
    recoverable: false,
  },

  // --- Fallback (always matches) ---
  {
    id: 'FALLBACK',
    match: () => true,
    errorType: 'unknown',
    i18nKey: 'errors.normalized.unknown',
    defaultMessage: 'Ocurrió un error inesperado. Intenta de nuevo.',
    recoverable: true,
  },
]

// ---------------------------------------------------------------------------
// User-facing errors
// ---------------------------------------------------------------------------

/**
 * Structural contract for errors that ALREADY carry a message written for the
 * end user — e.g. `AgentError` (core, `.userMessage`) or `HandlerError`
 * (backend, `.userMessage`). `normalizeError` respects that message instead of
 * replacing it with the catalog one, which is meant only for raw
 * infrastructure errors.
 *
 * It is detected by duck-typing on purpose: `@teros/shared` sits below
 * `@teros/core` and the backend, so it cannot import those classes. The
 * contract (a non-empty `userMessage` property) covers them all without coupling
 * layers and without every leak point (agent-loop, WsRouter, websocket-handler)
 * having to repeat the `instanceof` — the decision lives in a single place.
 */
export interface UserFacingError {
  readonly userMessage: string
}

export function isUserFacingError(error: unknown): error is UserFacingError {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { userMessage?: unknown }).userMessage === 'string' &&
    (error as { userMessage: string }).userMessage.trim().length > 0
  )
}

// ---------------------------------------------------------------------------
// normalizeError
// ---------------------------------------------------------------------------

export const SELF_HOSTED_MESSAGES: Record<string, string> = {
  STEP_LIMIT: 'The agent used all its steps for this turn and kept calling tools, so the turn was ended. A task is picked up again on its own; in a chat, write to it to continue.',
  MONGO_CONN_REFUSED: "We're running a little slow right now. Give it a moment and try again.",
  CONN_REFUSED: "Couldn't connect just now. Try again in a few seconds.",
  CONN_RESET: 'The connection dropped midway. Give it another go.',
  DNS_RESOLUTION: "Looks like something's off with your connection. Check it and try again.",
  TIMEOUT: 'That took longer than expected. Give it another go.',
  AUTH_EXPIRED: "Your session timed out. Sign back in and we'll pick up where you left off.",
  PERMISSION_DENIED: "This action needs a permission that isn't active right now.",
  FILE_NOT_FOUND: "Can't find that file — was it moved or renamed?",
  JSON_PARSE: 'The response came through incomplete. Give it another go.',
  CONTEXT_WINDOW: "This chat got long — I'll tidy it up a bit so we keep going.",
  RATE_LIMIT: "One moment — lots of activity. I'll retry shortly; nothing on your end.",
  LLM_SERVER_ERROR: 'The model took a moment too long. Retry, or try another one.',
  TOOL_UNAVAILABLE: 'That tool needs a moment. Try again.',
  NO_INSTANCE_MODEL: 'No model is connected to this Teros yet. Ask the person who runs it to connect one.',
  NO_MODEL_FOR_ADMIN: 'No model is connected to this Teros. Open Providers to connect one, or to set one as the default.',
  FALLBACK: "That didn't go through. Give it another go.",
}


export function normalizeError(error: unknown): NormalizedError {
  const { message, code, name, statusCode } = extractErrorInfo(error)

  const pattern = ERROR_CATALOG.find((p) => p.match({ message, code, name, statusCode }))!

  return {
    errorType: pattern.errorType,
    // If the error already exposes a user-facing message (AgentError, HandlerError),
    // it is respected — the application already wrote it for the user. The catalog
    // only replaces the message of raw infrastructure errors.
    userMessage: isUserFacingError(error)
      ? error.userMessage
      : isCloudEdition()
        ? pattern.defaultMessage
        : (SELF_HOSTED_MESSAGES[pattern.id] ?? pattern.defaultMessage),
    i18nKey: pattern.i18nKey,
    technicalMessage: message,
    recoverable: pattern.recoverable,
    patternId: pattern.id,
  }
}

function extractErrorInfo(error: unknown): {
  message: string
  code?: string
  name?: string
  statusCode?: number
} {
  if (error == null) {
    return { message: 'Unknown error' }
  }

  if (typeof error === 'string') {
    return { message: error }
  }

  if (typeof error === 'object') {
    const e = error as Record<string, any>
    const message =
      typeof e.message === 'string' ? e.message : String(error)
    const code = typeof e.code === 'string' ? e.code : undefined
    const name = typeof e.name === 'string' ? e.name : undefined
    const statusCode =
      typeof e.status === 'number'
        ? e.status
        : typeof e.statusCode === 'number'
          ? e.statusCode
          : undefined
    return { message, code, name, statusCode }
  }

  return { message: String(error) }
}
