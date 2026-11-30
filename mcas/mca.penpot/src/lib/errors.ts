/**
 * Coded errors for mca.penpot — same discipline as mca.sancho / mca.make so the
 * LLM can tell apart missing configuration (AUTH_REQUIRED), a rejected key
 * (AUTH_INVALID), bad arguments (BAD_REQUEST), a missing upstream tool
 * (NOT_SUPPORTED) and the Penpot-specific failure that matters most:
 * PLUGIN_NOT_CONNECTED — the browser tab holding the file is closed, asleep or
 * never connected the MCP plugin.
 */

export type PenpotErrorCode =
  /** No PENPOT_MCP_TOKEN configured (or the server reported no userToken). */
  | "AUTH_REQUIRED"
  /** The Penpot MCP server rejected the MCP key. */
  | "AUTH_INVALID"
  /** Invalid arguments — locally, or rejected upstream with its own message. */
  | "BAD_REQUEST"
  /** The requested entity (shape, API type, tool) does not exist. */
  | "NOT_FOUND"
  /** The running Penpot MCP server does not expose this tool at all. */
  | "NOT_SUPPORTED"
  /**
   * The MCP server is reachable and initialized, but no Penpot plugin is
   * attached to it — the tool call cannot reach any design file.
   */
  | "PLUGIN_NOT_CONNECTED"
  /** The call exceeded our client-side timeout. */
  | "TIMEOUT"
  /** Network / transport failure talking to the MCP server. */
  | "DEPENDENCY_UNAVAILABLE"
  /** The server answered something we cannot interpret, or failed on its side. */
  | "UPSTREAM_ERROR"

export class PenpotError extends Error {
  readonly code: PenpotErrorCode
  /**
   * Extra, actionable guidance for the agent (how to recover). Kept separate
   * from `message` so tool handlers can surface it verbatim.
   */
  readonly hint?: string

  constructor(code: PenpotErrorCode, message: string, hint?: string) {
    super(`[${code}] ${message}`)
    this.name = "PenpotError"
    this.code = code
    this.hint = hint
  }
}
