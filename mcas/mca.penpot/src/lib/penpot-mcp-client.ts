/**
 * MCP client for mca.penpot — talks to the official Penpot MCP server over the
 * Streamable HTTP transport: JSON-RPC 2.0 requests via POST, responses as SSE
 * (`text/event-stream`) or plain JSON.
 *
 * Endpoints (both serve the same MCP surface):
 *  - hosted:     https://design.penpot.app/mcp/stream?userToken=<MCP_KEY>
 *  - self-hosted: https://<penpot-domain>/mcp/stream?userToken=<MCP_KEY>
 *  - local:      http://localhost:4401/mcp   (npx -y @penpot/mcp)
 *
 * Auth model: the MCP key travels as the `userToken` query parameter (Penpot is
 * in multi-user mode upstream), NOT as a Bearer header. The key is therefore
 * part of the URL we POST to, which is why every error string goes through
 * `redact()` and we only ever log a fingerprint of the token.
 *
 * Session model (verified empirically 2026-11-16, see the MCA README):
 *  - The local server answers `initialize` with an `mcp-session-id` header; that
 *    id must be sent on every subsequent call or the server answers
 *    `HTTP 400 {"error":{"code":-32000,"message":"Bad Request: Server not
 *    initialized"}}`.
 *  - The hosted endpoint answers `initialize` with NO session header (it is
 *    stateless per request) — we must therefore treat a missing session id as
 *    valid, not as an error (mca.sancho raises there; Penpot cannot).
 *  - Upstream expires idle sessions after SESSION_TIMEOUT_MINUTES = 60, so a
 *    cached session can legitimately die between two tool calls. A dead session
 *    shows up as HTTP 400/-32000 "Server not initialized" (observed) or, on
 *    other deployments, HTTP 404/-32001 "Session not found". We re-initialize
 *    ONCE and retry the call — never in a loop.
 *
 * Failure shape (this is the subtle part):
 *  - Penpot NEVER sets `isError` on a tools/call result. A failed tool call is a
 *    normal HTTP 200 with `content[0].text` starting with "Tool execution
 *    failed: Error: …". We classify on that text, not on `isError`.
 *  - "No Penpot plugin instances are currently connected" / "No Penpot instance
 *    connected for user token" → PLUGIN_NOT_CONNECTED. The MCP server is fine;
 *    the browser tab holding the design file is not. The message tells the
 *    agent exactly what the user must do.
 *  - "No userToken found in session context" → the key never reached the server.
 *
 * Network calls use the global `fetch`; `fetchImpl` exists for unit tests.
 */

import { PenpotError } from "./errors"

/** Official hosted endpoint — the default for every install. */
export const DEFAULT_MCP_URL = "https://design.penpot.app/mcp/stream"

/**
 * Handshake / introspection timeout. `initialize` and `tools/list` are pure
 * metadata and answer in milliseconds; 20 s is already generous.
 */
const HANDSHAKE_TIMEOUT_MS = 20_000

/**
 * Tool-call timeout. The Penpot server forwards each call to the browser plugin
 * over WebSocket and gives up after PENPOT_MCP_TOOL_TIMEOUT_S (120 s by
 * default). Our client must outlive the server's own budget, otherwise we cut
 * calls the server would have completed — 180 s it is.
 */
export const DEFAULT_TOOL_TIMEOUT_MS = 180_000

/** Session TTL, mirroring upstream SESSION_TIMEOUT_MINUTES = 60 (plus slack). */
const SESSION_TTL_MS = 65 * 60 * 1000

const USER_AGENT = "Teros-MCA-Penpot/1.0"
const PROTOCOL_VERSION = "2025-03-26"
const CLIENT_INFO = { name: "mca-penpot", version: "1.0.0" } as const

/** Guidance shown to the agent whenever a tool call cannot reach a design file. */
export const PLUGIN_HINT =
  "The Penpot MCP server is running but no Penpot design file is attached to it. " +
  "Retry the call ONCE first: the plugin heartbeat goes stale while the browser tab sits in the " +
  "background, so the first call after an idle period can report this even though the plugin is " +
  "connected, and the next call usually succeeds. If the retry fails too, ask the user to: " +
  "(1) open the Penpot design file in their browser, (2) focus that browser tab " +
  "(a background, sleeping or frozen tab cannot answer), and (3) run File → MCP Server → Connect " +
  "in Penpot. If several Penpot tabs are connected, the server lists them and asks " +
  "which one to use — ask the user which file they mean."

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface PenpotMcpCredentials {
  /** Final MCP endpoint URL, already carrying the `userToken` query parameter. */
  url: string
  /** Raw Penpot MCP key. Never log it. */
  token: string
  /** `true` when the URL came from PENPOT_MCP_URL rather than the hosted default. */
  customUrl: boolean
}

export interface McpServerInfo {
  name: string
  version: string
  [key: string]: unknown
}

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: unknown
  [key: string]: unknown
}

/** JSON-RPC 2.0 message (response or error). */
export interface JsonRpcMessage {
  jsonrpc?: string
  id?: number | string | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

interface McpSession {
  /** `null` when the server is stateless (hosted endpoint returns no header). */
  sessionId: string | null
  serverInfo?: McpServerInfo
  protocolVersion?: string
  /** Agent guidance returned by initialize — cached and surfaced via penpot-status. */
  instructions?: string
  obtainedAt: number
  /** Cache key this session belongs to (URL + token fingerprint). */
  key: string
}

// ─── Secret hygiene ─────────────────────────────────────────────────────────

/**
 * Strip the token from any string we put in an error message or a log line.
 * Belt and braces: the URL we POST to embeds the key, so raw URL/error echoes
 * would leak it into agent transcripts.
 */
export function redact(text: string, token?: string): string {
  let out = text
  if (token && token.length >= 4) {
    out = out.split(token).join("***")
  }
  // Catch `userToken=...` in URLs even when the token was altered/trimmed.
  return out.replace(/(userToken=)[^&\s"']+/gi, "$1***")
}

/** Short non-reversible fingerprint of a token, safe to log. */
export function tokenFingerprint(token: string): string {
  if (!token) return "none"
  let hash = 0
  for (let i = 0; i < token.length; i++) {
    hash = (hash * 31 + token.charCodeAt(i)) | 0
  }
  return `len${token.length}:${(hash >>> 0).toString(16)}`
}

// ─── Credentials ────────────────────────────────────────────────────────────

/**
 * Compose the final MCP endpoint URL: `<PENPOT_MCP_URL>?userToken=<token>`.
 *
 * If the configured URL already carries a `userToken` parameter it is respected
 * as-is (the user pasted the ready-made URL from Penpot's Integrations page) and
 * the parameter is NOT appended a second time.
 */
export function composeMcpUrl(rawUrl: string, token: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new PenpotError("AUTH_REQUIRED", "PENPOT_MCP_URL is empty.")
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (err) {
    // `new URL()` echoes its input in the error message, and the input can carry
    // `?userToken=<key>` — redact before it lands in an agent transcript.
    const detail = redact(err instanceof Error ? err.message : "parse failed", token)
    throw new PenpotError(
      "BAD_REQUEST",
      `PENPOT_MCP_URL is not a valid URL (${detail})`,
      "Use the full Streamable HTTP endpoint, e.g. https://design.penpot.app/mcp/stream",
    )
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new PenpotError("BAD_REQUEST", `PENPOT_MCP_URL must be http(s), got ${parsed.protocol}`)
  }
  if (!parsed.searchParams.get("userToken")) {
    parsed.searchParams.set("userToken", token)
  }
  return parsed.toString()
}

/**
 * Read MCP credentials from user secrets, tolerating case variants of the key
 * names. PENPOT_MCP_URL is optional: absent means the official hosted server.
 */
export function mcpCredentialsFromSecrets(secrets: Record<string, string>): PenpotMcpCredentials {
  const token = (
    secrets.PENPOT_MCP_TOKEN ??
    secrets.penpot_mcp_token ??
    secrets.PENPOT_MCP_KEY ??
    ""
  ).trim()
  if (!token) {
    throw new PenpotError(
      "AUTH_REQUIRED",
      "PENPOT_MCP_TOKEN is not configured.",
      "Add the Penpot MCP key in this app's user secrets. Get it from Penpot → Your account → " +
        "Integrations → MCP Server (enable the feature, then generate a key — it is shown only once).",
    )
  }
  const customUrl = (secrets.PENPOT_MCP_URL ?? secrets.penpot_mcp_url ?? "").trim()
  const baseUrl = customUrl || DEFAULT_MCP_URL
  return { url: composeMcpUrl(baseUrl, token), token, customUrl: Boolean(customUrl) }
}

/** Endpoint label safe to show in tool output (no token). */
export function endpointLabel(creds: PenpotMcpCredentials): string {
  try {
    const u = new URL(creds.url)
    return `${u.origin}${u.pathname}`
  } catch {
    return redact(creds.url, creds.token)
  }
}

// ─── SSE parsing ────────────────────────────────────────────────────────────

/**
 * Parse an SSE body into the JSON-RPC messages it carries. Events are separated
 * by blank lines; several `data:` lines inside one event join with \n. Payloads
 * that are not JSON (keepalives, comments) are skipped.
 */
export function parseSseMessages(body: string): JsonRpcMessage[] {
  const messages: JsonRpcMessage[] = []
  for (const event of body.split(/\r?\n\r?\n/)) {
    const dataLines: string[] = []
    for (const line of event.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).startsWith(" ") ? line.slice(6) : line.slice(5))
      }
    }
    if (dataLines.length === 0) continue
    try {
      const parsed = JSON.parse(dataLines.join("\n")) as JsonRpcMessage
      if (parsed && typeof parsed === "object") messages.push(parsed)
    } catch {
      // Not JSON — a keepalive or comment event. That is expected on an SSE
      // stream, so there is nothing to report; the payload is simply skipped.
      const preview = dataLines.join("\n").slice(0, 120)
      console.error(`[mca.penpot] skipping non-JSON SSE event: ${preview}`)
    }
  }
  return messages
}

// ─── Low-level transport ────────────────────────────────────────────────────

interface RawRpcOutcome {
  status: number
  contentType: string
  message: JsonRpcMessage | null
  sessionId: string | null
}

async function postRpc(
  creds: PenpotMcpCredentials,
  body: Record<string, unknown>,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number },
  sessionId?: string | null,
): Promise<RawRpcOutcome> {
  const doFetch = opts.fetchImpl ?? fetch
  const timeoutMs = opts.timeoutMs ?? HANDSHAKE_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let res: Response
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "User-Agent": USER_AGENT,
    }
    if (sessionId) headers["mcp-session-id"] = sessionId
    res = await doFetch(creds.url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError"
    const detail = err instanceof Error ? err.message : String(err)
    if (aborted) {
      throw new PenpotError(
        "TIMEOUT",
        `Penpot MCP server did not answer within ${Math.round(timeoutMs / 1000)}s (${endpointLabel(creds)}).`,
        "The server may be overloaded, or the browser tab holding the design file is asleep. " +
          "Ask the user to focus the Penpot tab and retry.",
      )
    }
    throw new PenpotError(
      "DEPENDENCY_UNAVAILABLE",
      `Cannot reach the Penpot MCP server at ${endpointLabel(creds)}: ${redact(detail, creds.token)}`,
      "Check the endpoint (PENPOT_MCP_URL) and this machine's outbound network access.",
    )
  } finally {
    clearTimeout(timer)
  }

  const raw = await res.text().catch((err: unknown) => {
    // Body could not be read (connection dropped mid-response). Report it
    // rather than pretending we got an empty body.
    console.error(
      `[mca.penpot] failed to read response body (HTTP ${res.status}):`,
      err instanceof Error ? err.message : String(err),
    )
    return ""
  })
  const contentType = res.headers.get("content-type") ?? ""
  const responseSessionId = res.headers.get("mcp-session-id")

  let message: JsonRpcMessage | null = null
  if (contentType.includes("text/event-stream")) {
    const messages = parseSseMessages(raw)
    const id = body.id as number | string | undefined
    message =
      (id !== undefined ? messages.find((m) => m.id === id) : undefined) ?? messages[0] ?? null
  } else if (raw) {
    try {
      const parsed = JSON.parse(raw) as JsonRpcMessage
      if (parsed && typeof parsed === "object") message = parsed
    } catch {
      // Non-JSON body (empty 202 for notifications, HTML error page, …). Keep
      // `message` null and log only when the status already says it is an error,
      // so a normal empty 202 stays quiet.
      if (res.status >= 400) {
        console.error(
          `[mca.penpot] non-JSON error body (HTTP ${res.status}): ${redact(raw.slice(0, 200), creds.token)}`,
        )
      }
    }
  }

  return { status: res.status, contentType, message, sessionId: responseSessionId }
}

/** True when the upstream wrapped a failure inside a successful HTTP response. */
function toolFailureText(message: JsonRpcMessage | null): string | null {
  const result = message?.result as
    | { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
    | undefined
  if (!result) return null
  const text = (result.content ?? [])
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n\n")
  if (result.isError === true) return text || "(no error text returned)"
  // Penpot does not set isError — recognise its failure envelope instead.
  if (/^\s*Tool execution failed:/i.test(text)) return text
  return null
}

/** Map an upstream failure text to a coded error with actionable guidance. */
export function classifyToolFailure(text: string, toolName: string): PenpotError {
  if (/No Penpot plugin instances are currently connected/i.test(text)) {
    return new PenpotError(
      "PLUGIN_NOT_CONNECTED",
      `No Penpot tab is connected to the MCP server, so "${toolName}" cannot reach any design file.`,
      PLUGIN_HINT,
    )
  }
  if (/No Penpot instance connected for user token/i.test(text)) {
    return new PenpotError(
      "PLUGIN_NOT_CONNECTED",
      "No Penpot tab is connected for this MCP key (the key may also be wrong or revoked).",
      `${PLUGIN_HINT} If the user already connected the file, regenerate the key in Penpot → ` +
        "Your account → Integrations → MCP Server and update PENPOT_MCP_TOKEN.",
    )
  }
  if (/appears to be suspended|tab (?:is |was )?frozen|frozen tab/i.test(text)) {
    return new PenpotError(
      "PLUGIN_NOT_CONNECTED",
      `The Penpot browser tab appears to be suspended, so "${toolName}" cannot run.`,
      "Retry the call ONCE before concluding the plugin is down: the plugin heartbeat goes stale while " +
        "the tab sits in the background, so the first call after an idle period reports this even though " +
        "the plugin is connected, and the next call usually succeeds. If the retry fails too, ask the user " +
        "to bring the Penpot tab to the foreground (or pin it / add the site to the browser's \"always keep " +
        "these sites active\" list so it is not frozen), then retry.",
    )
  }
  if (/timed out after \d+ seconds?/i.test(text)) {
    return new PenpotError(
      "TIMEOUT",
      `Penpot did not finish "${toolName}" in time: ${text.slice(0, 300)}`,
      "The plugin operation was too slow or the tab went to sleep mid-call. Ask the user to focus " +
        "the Penpot tab and retry — and prefer smaller steps over one huge operation.",
    )
  }
  if (/No userToken found in session context/i.test(text)) {
    return new PenpotError(
      "AUTH_REQUIRED",
      "The Penpot MCP server received no user token for this call.",
      "PENPOT_MCP_TOKEN is missing or empty in user secrets. Add the Penpot MCP key and retry.",
    )
  }
  if (/API type .* not found/i.test(text)) {
    return new PenpotError(
      "NOT_FOUND",
      redact(text.replace(/^\s*Tool execution failed:\s*/i, "")),
      "Call penpot-overview first: its type list enumerates every valid API type name.",
    )
  }
  if (/Input validation error|Invalid arguments|Invalid input|expected .*received/i.test(text)) {
    return new PenpotError(
      "BAD_REQUEST",
      redact(text.replace(/^\s*Tool execution failed:\s*/i, "")),
      `Arguments for "${toolName}" are invalid upstream — check the schema with penpot-list-tools.`,
    )
  }
  if (/not found|does not exist|unknown shape/i.test(text)) {
    return new PenpotError("NOT_FOUND", redact(text.replace(/^\s*Tool execution failed:\s*/i, "")))
  }
  return new PenpotError(
    "UPSTREAM_ERROR",
    redact(text.replace(/^\s*Tool execution failed:\s*/i, "")),
    "The Penpot plugin reported an error while running the operation. Re-read penpot-overview / " +
      "penpot-api-info and retry with corrected code or arguments.",
  )
}

/**
 * Map a JSON-RPC `error` object to a coded error. Split out of
 * throwForOutcome() to keep each piece readable: the code table alone is six
 * branches, and -32602 is overloaded upstream (unknown tool AND bad args).
 */
function throwForRpcError(code: number, body: string, context: string): never {
  // The local Penpot server reports a dead/unknown session as -32000
  // "Server not initialized" *inside a JSON body* (HTTP 400). Check it before
  // the generic code mapping, or a recoverable session loss would surface as
  // an opaque upstream error and never trigger the re-init + retry.
  if (code === -32000 && /not initialized/i.test(body)) {
    throw sessionLostError(body)
  }
  if (code === -32001) {
    if (/token/i.test(body)) {
      throw new PenpotError(
        "AUTH_INVALID",
        `Penpot MCP server rejected the key on ${context}: ${body}`,
        "Regenerate the MCP key in Penpot → Your account → Integrations → MCP Server and update " +
          "PENPOT_MCP_TOKEN.",
      )
    }
    throw sessionLostError(body || "session not found")
  }
  if (code === -32601) {
    throw new PenpotError("NOT_SUPPORTED", `MCP method not found upstream (${context}): ${body}`)
  }
  if (code === -32602) {
    // -32602 is overloaded upstream: unknown tool name AND bad tool arguments.
    if (/tool .*not found/i.test(body)) {
      const toolName = body.replace(/.*Tool\s+/i, "").replace(/\s+not found.*/i, "")
      throw new PenpotError(
        "NOT_SUPPORTED",
        `The running Penpot MCP server does not expose a tool called "${toolName}".`,
        "Call penpot-list-tools to see what this server version actually exposes.",
      )
    }
    throw new PenpotError("BAD_REQUEST", `Invalid parameters on ${context}: ${body}`)
  }
  throw new PenpotError("UPSTREAM_ERROR", `Penpot MCP error ${code} on ${context}: ${body}`)
}

/** Throw for an unusable outcome, or return the successful message. */
function throwForOutcome(
  outcome: RawRpcOutcome,
  creds: PenpotMcpCredentials,
  context: string,
): JsonRpcMessage {
  const { status, message } = outcome
  const body = redact(message?.error?.message ?? "", creds.token)

  if (status === 401 || status === 403) {
    throw new PenpotError(
      "AUTH_INVALID",
      `Penpot MCP server rejected the request (HTTP ${status} on ${context}).`,
      "The Penpot MCP key is invalid or expired (keys expire). Regenerate it in Penpot → Your " +
        "account → Integrations → MCP Server and update PENPOT_MCP_TOKEN.",
    )
  }

  if (message?.error) {
    throwForRpcError(message.error.code, body, context)
  }

  // The local Penpot server also reports a dead session as a bare HTTP 400.
  if (status === 400 && /not initialized/i.test(body)) {
    throw sessionLostError(body)
  }

  if (status === 404) {
    throw sessionLostError(body || "HTTP 404")
  }

  if (status >= 500) {
    throw new PenpotError(
      "DEPENDENCY_UNAVAILABLE",
      `Penpot MCP server error (HTTP ${status}) on ${context}.`,
      "Upstream failure — retry once; if it persists, the hosted Penpot MCP service is having problems.",
    )
  }

  if (!message || message.result === undefined) {
    throw new PenpotError(
      "UPSTREAM_ERROR",
      `Unexpected response from the Penpot MCP server (HTTP ${status}, content-type ` +
        `"${outcome.contentType || "none"}") on ${context}.`,
    )
  }

  return message
}

/** Internal marker for a dead session — triggers the single re-init + retry. */
function sessionLostError(detail: string): PenpotError {
  const err = new PenpotError(
    "DEPENDENCY_UNAVAILABLE",
    `MCP session not usable (${detail}) — re-initializing.`,
  )
  // Tag it so isSessionLost() can recognise it without string matching.
  ;(err as PenpotError & { sessionLost?: boolean }).sessionLost = true
  return err
}

function isSessionLost(err: unknown): boolean {
  return (
    err instanceof PenpotError &&
    (err as PenpotError & { sessionLost?: boolean }).sessionLost === true
  )
}

// ─── Session lifecycle ──────────────────────────────────────────────────────

let cachedSession: McpSession | null = null
let nextRpcId = 1
let initInFlight: { key: string; promise: Promise<McpInitializeResult> } | null = null
/** Serialises session-aware RPCs so a reconnect never races another call. */
let rpcChain: Promise<unknown> = Promise.resolve()

/** Test hook — drop the cached session. */
export function _resetMcpSessionForTests(): void {
  cachedSession = null
  initInFlight = null
  rpcChain = Promise.resolve()
}

/** Test hook — inject a (possibly dead) session id to exercise the reconnect path. */
export function _setMcpSessionForTests(sessionId: string | null, key?: string): void {
  cachedSession = {
    sessionId,
    obtainedAt: Date.now(),
    key: key ?? "test",
  }
}

/** Read-only accessor for the cached session (penpot-status surfaces it). */
export function getCachedMcpSession(): Readonly<McpSession> | null {
  return cachedSession
}

function sessionKey(creds: PenpotMcpCredentials): string {
  return `${creds.url}|${tokenFingerprint(creds.token)}`
}

function isSessionFresh(session: McpSession, key: string): boolean {
  return session.key === key && Date.now() - session.obtainedAt < SESSION_TTL_MS
}

export interface McpInitializeResult {
  /** `null` when the server is stateless (hosted endpoint). */
  sessionId: string | null
  protocolVersion: string
  serverInfo: McpServerInfo
  /** Agent guidance from the server (read high_level_overview first…). */
  instructions?: string
}

/** Initialize a fresh MCP session and cache it. */
export function mcpInitialize(
  creds: PenpotMcpCredentials,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<McpInitializeResult> {
  const key = sessionKey(creds)
  if (initInFlight && initInFlight.key === key) return initInFlight.promise
  const promise = mcpInitializeUnguarded(creds, key, opts).finally(() => {
    if (initInFlight?.key === key) initInFlight = null
  })
  initInFlight = { key, promise }
  return promise
}

async function mcpInitializeUnguarded(
  creds: PenpotMcpCredentials,
  key: string,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<McpInitializeResult> {
  const outcome = await postRpc(
    creds,
    {
      jsonrpc: "2.0",
      id: nextRpcId++,
      method: "initialize",
      params: { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO },
    },
    {
      timeoutMs: opts.timeoutMs ?? HANDSHAKE_TIMEOUT_MS,
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
    },
  )
  const message = throwForOutcome(outcome, creds, "initialize")

  const result = (message.result ?? {}) as {
    protocolVersion?: string
    serverInfo?: McpServerInfo
    instructions?: string
  }

  const sessionId = outcome.sessionId ?? null

  cachedSession = {
    sessionId,
    serverInfo: result.serverInfo,
    protocolVersion: result.protocolVersion,
    instructions: result.instructions,
    obtainedAt: Date.now(),
    key,
  }

  // Handshake notification. A failure here is logged and tolerated: the session
  // is already usable for tools/list and tools/call, and aborting a working
  // initialize over a notification would break calls that would otherwise work.
  try {
    const note = await postRpc(
      creds,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      {
        timeoutMs: opts.timeoutMs ?? HANDSHAKE_TIMEOUT_MS,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      },
      sessionId,
    )
    if (note.status >= 400) {
      console.error(
        `[mca.penpot] notifications/initialized returned HTTP ${note.status} — continuing with the session anyway.`,
      )
    }
  } catch (err) {
    console.error(
      "[mca.penpot] notifications/initialized failed — continuing with the session anyway:",
      redact(err instanceof Error ? err.message : String(err), creds.token),
    )
  }

  return {
    sessionId,
    protocolVersion: result.protocolVersion ?? PROTOCOL_VERSION,
    serverInfo: result.serverInfo ?? { name: "penpot", version: "unknown" },
    instructions: result.instructions,
  }
}

/**
 * Session-aware JSON-RPC call: ensures a session, sends the request and, on a
 * dead session, re-initializes ONCE and retries.
 */
function mcpRpc(
  method: "tools/list" | "tools/call",
  params: Record<string, unknown> | undefined,
  creds: PenpotMcpCredentials,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<JsonRpcMessage> {
  const run = rpcChain.then(
    () => mcpRpcUnserialised(method, params, creds, opts),
    () => mcpRpcUnserialised(method, params, creds, opts),
  )
  rpcChain = run.catch((err: unknown) => {
    // The chain must never stay rejected, or every later call inherits the
    // failure. Log it here (the caller still receives the rejection via `run`).
    console.error(
      "[mca.penpot] RPC failed (chain continues):",
      redact(err instanceof Error ? err.message : String(err), creds.token),
    )
    return undefined
  })
  return run
}

async function mcpRpcUnserialised(
  method: "tools/list" | "tools/call",
  params: Record<string, unknown> | undefined,
  creds: PenpotMcpCredentials,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<JsonRpcMessage> {
  const key = sessionKey(creds)
  if (!cachedSession || !isSessionFresh(cachedSession, key)) {
    cachedSession = null
    await mcpInitialize(creds, opts)
  }

  const send = (sessionId: string | null) =>
    postRpc(
      creds,
      { jsonrpc: "2.0", id: nextRpcId++, method, ...(params !== undefined ? { params } : {}) },
      {
        timeoutMs: opts.timeoutMs ?? HANDSHAKE_TIMEOUT_MS,
        ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      },
      sessionId,
    )

  const currentSessionId = cachedSession?.sessionId ?? null
  try {
    return throwForOutcome(await send(currentSessionId), creds, method)
  } catch (err) {
    if (!isSessionLost(err)) throw err
    // Dead session → re-initialize once and retry (single retry, no loop).
    console.error(`[mca.penpot] session lost on ${method}; re-initializing and retrying once.`)
    cachedSession = null
    const fresh = await mcpInitialize(creds, opts)
    return throwForOutcome(await send(fresh.sessionId), creds, `${method} (after reconnect)`)
  }
}

// ─── Public API ─────────────────────────────────────────────────────────────

export interface McpListToolsResult {
  tools: McpToolInfo[]
  nextCursor?: string
}

/** tools/list — every tool the server exposes (name, description, inputSchema). */
export async function mcpListTools(
  creds: PenpotMcpCredentials,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number; cursor?: string } = {},
): Promise<McpListToolsResult> {
  const params = opts.cursor ? { cursor: opts.cursor } : undefined
  const message = await mcpRpc("tools/list", params, creds, opts)
  const result = (message.result ?? {}) as { tools?: McpToolInfo[]; nextCursor?: string }
  return {
    tools: Array.isArray(result.tools) ? result.tools : [],
    ...(typeof result.nextCursor === "string" ? { nextCursor: result.nextCursor } : {}),
  }
}

export interface McpContentItem {
  type?: string
  text?: string
  /** Base64 payload for `type: "image"` items (Penpot export_shape). */
  data?: string
  mimeType?: string
  [key: string]: unknown
}

export interface McpToolCallResult {
  /** Text content — all `type:"text"` items joined. */
  text: string
  /** Raw content array, so callers can pick up image payloads. */
  content: McpContentItem[]
  structuredContent?: unknown
}

/**
 * tools/call — execute a tool by exact name. Throws a coded PenpotError on
 * failure (Penpot reports failures inside a 200 response, see classifyToolFailure).
 */
export async function mcpCallTool(
  name: string,
  args: Record<string, unknown>,
  creds: PenpotMcpCredentials,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number } = {},
): Promise<McpToolCallResult> {
  if (typeof name !== "string" || !name.trim()) {
    throw new PenpotError("BAD_REQUEST", "Missing MCP tool name.")
  }
  const message = await mcpRpc("tools/call", { name: name.trim(), arguments: args ?? {} }, creds, {
    timeoutMs: opts.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  })

  const failure = toolFailureText(message)
  if (failure !== null) {
    throw classifyToolFailure(failure, name.trim())
  }

  const result = (message.result ?? {}) as {
    content?: McpContentItem[]
    structuredContent?: unknown
  }
  const content = Array.isArray(result.content) ? result.content : []
  const text = content
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text as string)
    .join("\n\n")

  if (content.length === 0 && result.structuredContent !== undefined) {
    return {
      text: JSON.stringify(result.structuredContent, null, 2),
      content: [],
      structuredContent: result.structuredContent,
    }
  }

  return {
    text,
    content,
    ...(result.structuredContent !== undefined
      ? { structuredContent: result.structuredContent }
      : {}),
  }
}

/**
 * Return the tool names the server currently exposes. Cached per process for a
 * short window so `penpot-call` validation does not cost an extra round trip on
 * every invocation.
 */
let toolsCache: { key: string; names: Set<string>; fetchedAt: number } | null = null
const TOOLS_CACHE_TTL_MS = 60_000

export async function mcpToolNames(
  creds: PenpotMcpCredentials,
  opts: { fetchImpl?: FetchLike; timeoutMs?: number; refresh?: boolean } = {},
): Promise<Set<string>> {
  const key = sessionKey(creds)
  if (
    !opts.refresh &&
    toolsCache &&
    toolsCache.key === key &&
    Date.now() - toolsCache.fetchedAt < TOOLS_CACHE_TTL_MS
  ) {
    return toolsCache.names
  }
  const { tools } = await mcpListTools(creds, opts)
  const names = new Set(tools.map((t) => t.name))
  toolsCache = { key, names, fetchedAt: Date.now() }
  return names
}

/** Test hook — drop the cached tools/list. */
export function _resetToolsCacheForTests(): void {
  toolsCache = null
}
