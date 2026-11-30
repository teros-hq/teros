/**
 * Shared helpers for the MCP-backed tools of mca.penpot.
 */

import type { ToolContext } from "@teros/mca-sdk"
import { PenpotError } from "../lib/errors"
import {
  type McpToolCallResult,
  mcpCallTool,
  mcpCredentialsFromSecrets,
  mcpToolNames,
  type PenpotMcpCredentials,
} from "../lib/penpot-mcp-client"
import { getUserSecretsSafe } from "./_helpers"

/** Resolve MCP credentials (PENPOT_MCP_TOKEN + optional PENPOT_MCP_URL) from user secrets. */
export async function requireMcpCredentials(context: ToolContext): Promise<PenpotMcpCredentials> {
  const secrets = await getUserSecretsSafe(context)
  return mcpCredentialsFromSecrets(secrets)
}

/**
 * Call a Penpot MCP tool and return the parsed result.
 *
 * Penpot answers with free-form text (or an image, for export_shape), so we
 * cannot JSON.parse blindly the way mca.sancho does: `high_level_overview` and
 * `penpot_api_info` return markdown, and `execute_code` returns whatever the
 * agent's own code returned. Callers get both the raw text and the content
 * array and decide.
 */
export async function callMcpTool(
  creds: PenpotMcpCredentials,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolCallResult> {
  return mcpCallTool(name, args, creds)
}

/**
 * Call a Penpot MCP tool whose answer is JSON-ish text and parse it, falling
 * back to a `{ text }` envelope when it is not JSON.
 */
export async function callMcpToolJson<T = unknown>(
  creds: PenpotMcpCredentials,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await callMcpTool(creds, name, args)
  const raw = result.text.trim()
  if (raw.length === 0) return {} as T
  try {
    return JSON.parse(raw) as T
  } catch (err) {
    // Not JSON — keep the text addressable instead of pretending it is data.
    console.error(
      `[mca.penpot] tool "${name}" returned non-JSON text (${err instanceof Error ? err.message : "parse error"}) — wrapping as { text }.`,
    )
    return { text: result.text } as T
  }
}

/**
 * Verify the connected Penpot MCP server exposes `name` before calling it, so a
 * missing tool yields NOT_SUPPORTED (with the real tool list) instead of a
 * confusing upstream argument error. Refreshes tools/list once on a miss.
 */
export async function assertToolAvailable(
  creds: PenpotMcpCredentials,
  name: string,
): Promise<void> {
  let names = await mcpToolNames(creds)
  if (names.has(name)) return
  names = await mcpToolNames(creds, { refresh: true })
  if (names.has(name)) return
  throw new PenpotError(
    "NOT_SUPPORTED",
    `This Penpot MCP server does not expose the "${name}" tool (available: ${[...names].join(", ") || "none"}).`,
    "The tool set depends on how the server runs: the hosted server omits tools that need local " +
      "filesystem access. Use penpot-list-tools to inspect the exact surface of the connected server.",
  )
}

/**
 * Accept a required string argument (trimmed) or throw a coded BAD_REQUEST
 * naming the field — mirrors the server's own validation messages.
 */
export function requireString(field: string, value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new PenpotError("BAD_REQUEST", `Missing or empty "${field}" argument.`)
  }
  return value.trim()
}

/** Accept an optional string argument (trimmed) or undefined. */
export function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/** Turn any thrown value into the message an agent should see. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
