#!/usr/bin/env npx tsx

/**
 * mca.penpot — client of the official Penpot MCP server, so Teros agents can
 * read and modify a design file that the user has open in Penpot.
 *
 * Transport: MCP over Streamable HTTP (JSON-RPC 2.0 POST, SSE or JSON replies).
 * Default endpoint: https://design.penpot.app/mcp/stream?userToken=<MCP_KEY>,
 * overridable with PENPOT_MCP_URL for a self-hosted Penpot.
 *
 * Product constraint worth keeping in mind while reading this code: the Penpot
 * MCP server does not read files over a REST API. It relays every tool call over
 * a WebSocket to the Penpot MCP plugin running in the user's browser tab
 * (File → MCP Server → Connect). So `initialize` and `tools/list` work with
 * nothing open, while every real tool call needs that tab alive and focused.
 *
 * Tools:
 *   - -health-check      : SDK health contract (endpoint + key configured)
 *   - penpot-status      : initialize + tools/list — is the MCP server reachable?
 *   - penpot-list-tools  : introspect the upstream tool surface (it changes)
 *   - penpot-overview    : high_level_overview — read this first
 *   - penpot-api-info    : penpot_api_info — Penpot Plugin API docs
 *   - penpot-export-shape: export_shape → PNG/SVG as a permanent object URL
 *   - penpot-execute-code: execute_code — runs JS on the open file (writes!)
 *   - penpot-call        : generic passthrough for any upstream tool
 *
 * Uses McaServer from @teros/mca-sdk for automatic transport detection (stdio
 * for tool discovery / HTTP for the runtime).
 */

import { McaServer } from "@teros/mca-sdk"
import {
  healthCheck,
  penpotApiInfoTool,
  penpotCallTool,
  penpotExecuteCodeTool,
  penpotExportShapeTool,
  penpotListToolsTool,
  penpotOverviewTool,
  penpotStatusTool,
} from "./tools"

export function createPenpotServer(): McaServer {
  const server = new McaServer({
    id: "mca.penpot",
    name: "Penpot",
    version: "1.0.0",
  })

  server.tool("-health-check", healthCheck)
  server.tool("penpot-status", penpotStatusTool)
  server.tool("penpot-list-tools", penpotListToolsTool)
  server.tool("penpot-overview", penpotOverviewTool)
  server.tool("penpot-api-info", penpotApiInfoTool)
  server.tool("penpot-export-shape", penpotExportShapeTool)
  server.tool("penpot-execute-code", penpotExecuteCodeTool)
  server.tool("penpot-call", penpotCallTool)

  return server
}

const isDirectEntry = import.meta.url === `file://${process.argv[1]}`
if (isDirectEntry) {
  const server = createPenpotServer()
  server
    .start()
    .then(() => {
      console.error("Penpot MCA server running")
    })
    .catch((err: unknown) => {
      console.error("Failed to start Penpot MCA:", err)
      process.exit(1)
    })
}
