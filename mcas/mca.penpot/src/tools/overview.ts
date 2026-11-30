/**
 * Reading tools for mca.penpot — penpot-overview and penpot-api-info.
 *
 * Both are thin, read-only wrappers over the upstream guidance tools. They exist
 * as first-class tools because every real Penpot workflow starts by reading
 * them: `high_level_overview` teaches the Penpot API model and `penpot_api_info`
 * gives the exact shape of a type before code is written against it.
 */

import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import {
  assertToolAvailable,
  callMcpTool,
  optionalString,
  requireMcpCredentials,
  requireString,
} from "./_mcp-helpers"

const VERSION = "1.0.0"

/** penpot-overview — wrapper of `high_level_overview`. */
export const penpotOverviewTool: ToolConfig<Record<string, never>, unknown> = {
  description:
    "Read the Penpot high-level overview from the connected design file: how the Penpot Plugin API is organized (file → pages → shapes), which API types exist, and how to work with them. " +
    "Returns the overview text. ALWAYS call this once at the start of a Penpot session — the upstream server itself instructs clients to do so, and it also tells you whether a design file is actually reachable. " +
    "If it fails with PLUGIN_NOT_CONNECTED, no Penpot tab is attached to the MCP server (the user has to open the file and run File → MCP Server → Connect).",
  parameters: { type: "object", properties: {} },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: true,
    openWorldHint: true,
    summary: "Read the Penpot Plugin API overview for the connected file.",
    group: "Design reading",
  },
  handler: async (_args: Record<string, never>, context: ToolContext) => {
    const creds = await requireMcpCredentials(context)
    await assertToolAvailable(creds, "high_level_overview")
    const result = await callMcpTool(creds, "high_level_overview", {})
    return { overview: result.text }
  },
}

/** Arguments for penpot-api-info. */
export interface PenpotApiInfoArgs {
  type: string
  member?: string
}

/** penpot-api-info — wrapper of `penpot_api_info`. */
export const penpotApiInfoTool: ToolConfig<PenpotApiInfoArgs, unknown> = {
  description:
    'Retrieve Penpot Plugin API documentation for one type (and optionally one of its members), e.g. type "Board", "Text", "Fill", "ImageData" or "Penpot". ' +
    "Returns the type's interface definition, properties and methods as text. Use it BEFORE writing code for penpot-execute-code so the API calls are real — the Penpot API is not the same as Figma's. " +
    "The list of valid type names is printed by penpot-overview.",
  parameters: {
    type: "object",
    properties: {
      type: {
        type: "string",
        description:
          'API type name, exact case (e.g. "Penpot", "Board", "Rectangle", "Text", "Fill", "ImageData", "Page").',
      },
      member: {
        type: "string",
        description:
          'Optional member (property or method) name to focus on, e.g. "fills" or "uploadMediaUrl".',
      },
    },
    required: ["type"],
  },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: true,
    openWorldHint: true,
    summary: "Read the Penpot Plugin API docs for a type or member.",
    group: "Design reading",
  },
  handler: async (args: PenpotApiInfoArgs, context: ToolContext) => {
    const type = requireString("type", args.type)
    const member = optionalString(args.member)
    const creds = await requireMcpCredentials(context)
    await assertToolAvailable(creds, "penpot_api_info")
    const result = await callMcpTool(creds, "penpot_api_info", member ? { type, member } : { type })
    return { type, member: member ?? null, documentation: result.text }
  },
}
