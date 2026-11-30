/**
 * -health-check — SDK contract tool.
 *
 * What it can and cannot verify is worth stating precisely, because Penpot's
 * server does not validate the key on `initialize` / `tools/list`:
 *  - Without PENPOT_MCP_TOKEN the MCA cannot talk to Penpot at all → blocking
 *    issue with the user action needed.
 *  - With a token, a live `initialize` + `tools/list` proves the endpoint is
 *    reachable and speaks MCP. It does NOT prove the key is valid, and it does
 *    NOT prove a Penpot tab is attached — both only surface on a tool call, so
 *    they are reported as a standing note rather than pretended away.
 */

import { HealthCheckBuilder, type ToolConfig, type ToolContext } from "@teros/mca-sdk"
import { PenpotError } from "../lib/errors"
import { mcpCredentialsFromSecrets, mcpInitialize, mcpListTools } from "../lib/penpot-mcp-client"
import { getUserSecretsSafe } from "./_helpers"

const VERSION = "1.0.0"

/** Shown with every healthy result — the plugin step no probe can verify. */
const PLUGIN_NOTE =
  "A connected Penpot tab is still required for design operations: open the file in Penpot and run " +
  "File → MCP Server → Connect, keeping that tab awake. initialize and tools/list do not touch a " +
  "design file, and the Penpot server does not validate the MCP key until the first tool call."

export const healthCheck: ToolConfig<Record<string, never>, unknown> = {
  description:
    "Internal health check. Verifies that the Penpot MCP endpoint is reachable and speaks MCP (live initialize + tools/list) and that PENPOT_MCP_TOKEN is configured. A missing token or an unreachable endpoint surfaces as a blocking issue with the user action needed to fix it.",
  parameters: { type: "object", properties: {} },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (_args: Record<string, never>, context: ToolContext) => {
    const secrets = await getUserSecretsSafe(context)
    const builder = new HealthCheckBuilder({ user: secrets })
      .setVersion(VERSION)
      .setUptime(Math.floor(process.uptime()))

    let creds: ReturnType<typeof mcpCredentialsFromSecrets>
    try {
      creds = mcpCredentialsFromSecrets(secrets)
    } catch (err) {
      const message =
        err instanceof PenpotError ? err.message : "PENPOT_MCP_TOKEN is not configured"
      builder.addIssue("SYSTEM_CONFIG_MISSING", message, {
        type: "user_action",
        description:
          "Add PENPOT_MCP_TOKEN in this app's user secrets. Get the key from Penpot → Your account → " +
          "Integrations → MCP Server (enable it, then generate a key — shown only once).",
      })
      return builder.build()
    }

    try {
      const init = await mcpInitialize(creds)
      const { tools } = await mcpListTools(creds)
      return {
        ...builder.build(),
        notes: [
          `Penpot MCP server reachable: ${init.serverInfo.name} ${init.serverInfo.version}, ` +
            `protocol ${init.protocolVersion}, ${tools.length} tools (${tools.map((t) => t.name).join(", ")}).`,
          PLUGIN_NOTE,
        ],
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Penpot MCP probe failed"
      if (err instanceof PenpotError && err.code === "AUTH_INVALID") {
        builder.addIssue("AUTH_INVALID", "The Penpot MCP server rejected the MCP key", {
          type: "user_action",
          description:
            "Regenerate the MCP key in Penpot → Your account → Integrations → MCP Server and update " +
            "PENPOT_MCP_TOKEN. Keys expire.",
        })
      } else if (
        err instanceof PenpotError &&
        (err.code === "TIMEOUT" || err.code === "DEPENDENCY_UNAVAILABLE")
      ) {
        builder.addIssue("DEPENDENCY_UNAVAILABLE", `Penpot MCP server unreachable: ${message}`, {
          type: "auto_retry",
          description:
            "Could not reach the Penpot MCP endpoint — network issue, or PENPOT_MCP_URL points somewhere wrong.",
        })
      } else {
        builder.addIssue("INTERNAL_ERROR", `Penpot MCP probe failed: ${message}`, {
          type: "auto_retry",
          description:
            "Unexpected response from the Penpot MCP endpoint — retry, and check the endpoint URL.",
        })
      }
      return { ...builder.build(), notes: [PLUGIN_NOTE] }
    }
  },
}
