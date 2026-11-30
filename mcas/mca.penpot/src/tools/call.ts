/**
 * penpot-call — the generic escape hatch into the Penpot MCP server.
 *
 * The upstream tool set is not stable (`capabilities.tools.listChanged: true`),
 * so a curated wrapper for every tool would rot. penpot-call reaches anything
 * `tools/list` advertises, and validates the name against that list first so a
 * typo yields NOT_SUPPORTED with the real names instead of an upstream
 * argument error.
 *
 * It is NOT read-only: it can invoke `execute_code`, which mutates the user's
 * open design file.
 */

import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import { PenpotError } from "../lib/errors"
import { mcpToolNames } from "../lib/penpot-mcp-client"
import { callMcpTool, requireMcpCredentials } from "./_mcp-helpers"

const VERSION = "1.0.0"

/** Arguments for penpot-call. */
export interface PenpotCallArgs {
  name: string
  arguments?: string | Record<string, unknown>
}

export const penpotCallTool: ToolConfig<PenpotCallArgs, unknown> = {
  description:
    "Execute ANY tool exposed by the connected Penpot MCP server, by exact name, with a JSON arguments object. " +
    "This is the escape hatch for tools that have no dedicated wrapper here, and for tools Penpot adds in future server versions. " +
    "Params: `name` (exact upstream tool name, validated against the server's tools/list — use penpot-list-tools to see valid names and their inputSchema) and `arguments` (JSON object or JSON string). " +
    "Returns { tool, result } where result is the upstream answer as text, parsed as JSON when it is JSON. " +
    'NOT read-only: if you pass name "execute_code" it runs arbitrary code against the user\'s open design file — describe the change before doing that. ' +
    "Requires the user to have the Penpot file open with the MCP plugin connected, or it fails with PLUGIN_NOT_CONNECTED.",
  parameters: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description:
          'Exact upstream tool name (e.g. "high_level_overview", "export_shape", "penpot_api_info"). Validated against tools/list.',
      },
      arguments: {
        description:
          'Arguments for the upstream tool: a JSON object (e.g. {"type":"Board"}) or an equivalent JSON string. Omit for tools with no parameters.',
        // Intentionally untyped (object or string) — validated in the handler.
      },
    },
    required: ["name"],
  },
  annotations: {
    version: VERSION,
    stability: "stable",
    // Not read-only: this can dispatch execute_code.
    readOnlyHint: false,
    openWorldHint: true,
    summary: "Call any tool exposed by the Penpot MCP server by name.",
    group: "Design writing",
    intentTemplate: "Call Penpot tool {name}",
  },
  handler: async (args: PenpotCallArgs, context: ToolContext) => {
    const name = typeof args.name === "string" ? args.name.trim() : ""
    if (!name) {
      throw new PenpotError(
        "BAD_REQUEST",
        'Missing "name" argument — the exact upstream tool name.',
      )
    }

    const toolArgs = parseToolArgs(args.arguments)
    const creds = await requireMcpCredentials(context)

    // Validate against the live tools/list so a wrong name fails loudly and
    // usefully rather than as an opaque upstream error.
    const names = await mcpToolNames(creds)
    if (!names.has(name)) {
      const refreshed = await mcpToolNames(creds, { refresh: true })
      if (!refreshed.has(name)) {
        throw new PenpotError(
          "NOT_SUPPORTED",
          `The Penpot MCP server does not expose a tool called "${name}".`,
          `Available tools: ${[...refreshed].join(", ") || "none"}. Use penpot-list-tools for names, descriptions and schemas.`,
        )
      }
    }

    const result = await callMcpTool(creds, name, toolArgs)
    return {
      tool: name,
      result: parseMaybeJson(result.text),
      ...(result.content.some((c) => c.type === "image")
        ? {
            note: "The upstream answer contains an image payload; use penpot-export-shape to get it as a permanent URL.",
          }
        : {}),
    }
  },
}

/** Accept a JSON string or plain object as tool arguments; reject anything else. */
export function parseToolArgs(raw: unknown): Record<string, unknown> {
  if (raw == null) return {}
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === "string" && raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      throw new Error("not a plain object")
    } catch (err) {
      throw new PenpotError(
        "BAD_REQUEST",
        `Invalid "arguments" — expected a JSON object (or JSON string), got: ${String(raw).slice(0, 120)}`,
        err instanceof Error ? err.message : undefined,
      )
    }
  }
  return {}
}

/** Parse JSON-looking text so agents get structure; keep raw text otherwise. */
function parseMaybeJson(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  if (!/^[[{]/.test(trimmed)) return trimmed
  try {
    return JSON.parse(trimmed)
  } catch (err) {
    // Structured-looking but unparseable: keep the text (it is still the
    // answer) and log so a systematic serialization bug is visible.
    console.error(
      "[mca.penpot] penpot-call got JSON-looking text that failed to parse:",
      err instanceof Error ? err.message : String(err),
    )
    return trimmed
  }
}
