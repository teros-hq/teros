/**
 * Connection / introspection tools for mca.penpot.
 *
 * penpot-status and penpot-list-tools only need `initialize` and `tools/list`,
 * neither of which touches a design file — so they work with the Penpot browser
 * tab closed and double as a real health check of key + endpoint + protocol.
 */

import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import {
  endpointLabel,
  getCachedMcpSession,
  mcpInitialize,
  mcpListTools,
} from "../lib/penpot-mcp-client"
import { clampLimit } from "./_helpers"
import { requireMcpCredentials } from "./_mcp-helpers"

const VERSION = "1.0.0"

const STATUS_CONTRACT =
  "a successful status does NOT mean a design file is reachable: initialize and tools/list need no Penpot tab, " +
  "but every real tool call does. The user must open the file in Penpot and run File → MCP Server → Connect."

/** penpot-status — initialize + tools/list; the real health check. */
export const penpotStatusTool: ToolConfig<Record<string, never>, unknown> = {
  description:
    "Check the connection to the Penpot MCP server: runs initialize + tools/list and returns { ok, endpoint, server, protocolVersion, toolCount, tools, sessionActive, serverInstructions }. " +
    "Use it FIRST to confirm PENPOT_MCP_TOKEN and the endpoint work. " +
    `Note: ${STATUS_CONTRACT}`,
  parameters: { type: "object", properties: {} },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: true,
    openWorldHint: true,
    summary: "Check the Penpot MCP connection and list the available tools.",
    group: "Connection",
  },
  handler: async (_args: Record<string, never>, context: ToolContext) => {
    const creds = await requireMcpCredentials(context)
    const init = await mcpInitialize(creds)
    const { tools } = await mcpListTools(creds)
    const session = getCachedMcpSession()
    return {
      ok: true,
      endpoint: endpointLabel(creds),
      customEndpoint: creds.customUrl,
      server: init.serverInfo,
      protocolVersion: init.protocolVersion,
      toolCount: tools.length,
      tools: tools.map((t) => t.name),
      sessionActive: Boolean(session),
      sessionIdState: session?.sessionId
        ? "server-issued mcp-session-id"
        : "stateless (no mcp-session-id header)",
      serverInstructions: init.instructions,
      designFileReachable: `unknown — ${STATUS_CONTRACT}`,
    }
  },
}

/** Arguments for penpot-list-tools. */
export interface PenpotListToolsArgs {
  includeSchema?: boolean
  limit?: number
}

/**
 * penpot-list-tools — introspection over the upstream Penpot tool surface.
 * Essential because the exposed set changes between server versions and between
 * hosted (remote) and local deployments.
 */
export const penpotListToolsTool: ToolConfig<PenpotListToolsArgs, unknown> = {
  description:
    "List the tools exposed by the connected Penpot MCP server, with name, description and (optionally) the full inputSchema. " +
    "The set depends on the deployment: the hosted server (design.penpot.app) exposes execute_code, high_level_overview, penpot_api_info and export_shape, " +
    "while a local server (npx -y @penpot/mcp) also exposes import_image because it has filesystem access. " +
    'Call this before writing a penpot-call by hand, and whenever a Penpot tool answers "not found" — a new server version may have added or dropped tools.',
  parameters: {
    type: "object",
    properties: {
      includeSchema: {
        type: "boolean",
        description:
          "Include each tool inputSchema (JSON Schema). Defaults to false; set true before writing a penpot-call by hand.",
      },
      limit: {
        type: "number",
        description: "Max tools to return (default 50).",
      },
    },
  },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: true,
    openWorldHint: true,
    summary: "List the tools exposed by the Penpot MCP server.",
    group: "Connection",
  },
  handler: async (args: PenpotListToolsArgs, context: ToolContext) => {
    const creds = await requireMcpCredentials(context)
    const { tools } = await mcpListTools(creds)
    const limit = clampLimit(args.limit, 50, 200)
    const page = tools.slice(0, limit).map((t) => ({
      name: t.name,
      description: typeof t.description === "string" ? t.description : undefined,
      ...(args.includeSchema === true ? { inputSchema: t.inputSchema } : {}),
    }))
    return {
      tools: page,
      total: tools.length,
      note:
        tools.length > limit
          ? `Showing ${limit} of ${tools.length} tools — raise limit.`
          : undefined,
    }
  },
}
