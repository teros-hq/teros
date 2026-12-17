#!/usr/bin/env bun

/**
 * Requests MCA — how an agent asks the person for what it needs to go on
 * (docs/specs/core/requests.md).
 *
 * @spec PREQ-REQ-1
 */
import { McaServer } from "@teros/mca-sdk"
import { TOOLS, VERSION } from "./tools"

const server = new McaServer({ id: "mca.teros.requests", name: "Requests", version: VERSION })
for (const { name, tool } of TOOLS) server.tool(name, tool)

server.start().catch((error) => {
  console.error("[Requests MCA] Fatal error:", error)
  process.exit(1)
})
