#!/usr/bin/env bun
/**
 * Teros Admin (community) — look after a community install from a conversation.
 *
 * Reload, catalogue sync, status, and every Setup row, through the backend's
 * `admin-community.*` actions. This app owns no data and no secret ever passes
 * through it: a secret is typed by the person in a form shown in the chat.
 *
 * @spec CADM-REQ-1
 */
import { McaServer } from "@teros/mca-sdk"
import { initializeWsClient } from "./bridge"
import { TOOLS } from "./tools"

const server = new McaServer({
  id: "mca.teros.admin.community",
  name: "Teros Admin",
  version: "1.0.0",
})

for (const [name, tool] of TOOLS) server.tool(name, tool)

async function main(): Promise<void> {
  await initializeWsClient()
  await server.start()
}

main().catch((error) => {
  console.error("[Teros Admin] Fatal error:", error)
  process.exit(1)
})
