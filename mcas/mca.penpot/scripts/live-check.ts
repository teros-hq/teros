/**
 * Live verification harness for mca.penpot.
 *
 * Drives the real client against a real Penpot MCP endpoint using the key in
 * `.secrets/mcas/mca.penpot/credentials.json`. Prints only what is safe to
 * print: the endpoint label (token stripped), server info, tool names and coded
 * error codes — never the key itself.
 *
 * Usage:
 *   bun scripts/live-check.ts            # hosted endpoint from user secrets
 *   bun scripts/live-check.ts --local    # http://localhost:4401/mcp instead
 */

import { readFileSync } from "fs"
import { join } from "path"
import { PenpotError } from "../src/lib/errors"
import {
  composeMcpUrl,
  DEFAULT_MCP_URL,
  endpointLabel,
  mcpCallTool,
  mcpCredentialsFromSecrets,
  mcpInitialize,
  mcpListTools,
  redact,
  tokenFingerprint,
} from "../src/lib/penpot-mcp-client"

const SECRETS_PATH = join(import.meta.dir, "../../..", ".secrets/mcas/mca.penpot/credentials.json")

function loadSecrets(): Record<string, string> {
  const raw = readFileSync(SECRETS_PATH, "utf-8")
  return JSON.parse(raw) as Record<string, string>
}

/** Report a coded error without ever echoing the key. */
function reportFailure(label: string, err: unknown, token: string): void {
  if (err instanceof PenpotError) {
    console.log(`  ✗ ${label}: ${err.code}`)
    console.log(`    message: ${redact(err.message, token)}`)
    if (err.hint) console.log(`    hint: ${redact(err.hint, token)}`)
  } else {
    console.log(`  ✗ ${label}: UNEXPECTED ${err instanceof Error ? err.message : String(err)}`)
  }
}

async function main(): Promise<void> {
  const useLocal = process.argv.includes("--local")
  const secrets = loadSecrets()
  const token = secrets.PENPOT_MCP_TOKEN ?? ""

  if (!token) {
    console.log("No PENPOT_MCP_TOKEN in secrets — nothing to verify.")
    process.exitCode = 1
    return
  }

  console.log(`Key present: ${tokenFingerprint(token)} (never printed in full)`)

  const creds = mcpCredentialsFromSecrets(
    useLocal ? { PENPOT_MCP_TOKEN: token, PENPOT_MCP_URL: "http://localhost:4401/mcp" } : secrets,
  )
  console.log(`Endpoint: ${endpointLabel(creds)}`)

  // ── 1. initialize ────────────────────────────────────────────────────────
  let serverInfo: { name: string; version: string } | null = null
  try {
    const init = await mcpInitialize(creds)
    serverInfo = init.serverInfo
    console.log("\n1. initialize")
    console.log(`  ✓ server: ${init.serverInfo.name} ${init.serverInfo.version}`)
    console.log(`  ✓ protocolVersion: ${init.protocolVersion}`)
    console.log(`  ✓ session: ${init.sessionId ?? "none (stateless)"}`)
    if (init.instructions)
      console.log(`  ✓ instructions: ${init.instructions.replace(/\n/g, " ").slice(0, 140)}…`)
  } catch (err) {
    reportFailure("initialize", err, token)
    process.exitCode = 1
    return
  }

  // ── 2. tools/list ────────────────────────────────────────────────────────
  try {
    const { tools } = await mcpListTools(creds)
    console.log(`\n2. tools/list → ${tools.length} tools`)
    for (const t of tools) {
      const schema = t.inputSchema as
        | { properties?: Record<string, unknown>; required?: string[] }
        | undefined
      const props = schema?.properties ? Object.keys(schema.properties).join(", ") : "(none)"
      const required = schema?.required?.length ? ` | required: ${schema.required.join(", ")}` : ""
      console.log(`  • ${t.name}: ${props}${required}`)
    }
  } catch (err) {
    reportFailure("tools/list", err, token)
    process.exitCode = 1
    return
  }

  // ── 3. real tool call → should be PLUGIN_NOT_CONNECTED ───────────────────
  // `execute_code` is dispatched to the browser plugin, so it needs a connected
  // Penpot tab. `high_level_overview` deliberately does NOT — it is served by the
  // MCP server itself, so it always succeeds and proves nothing about the plugin.
  console.log("\n3. tools/call execute_code (needs a connected Penpot tab)")
  try {
    const res = await mcpCallTool("execute_code", { code: "return 1 + 1" }, creds)
    console.log(`  ⚠ succeeded — a Penpot tab IS connected (returned: ${res.text.slice(0, 80)})`)
  } catch (err) {
    if (err instanceof PenpotError && err.code === "PLUGIN_NOT_CONNECTED") {
      console.log(
        "  ✓ PLUGIN_NOT_CONNECTED (correct for this check: server reachable, no design file attached)",
      )
      console.log(`    hint: ${err.hint?.slice(0, 140)}…`)
    } else {
      reportFailure("tools/call", err, token)
      process.exitCode = 1
    }
  }

  // A server-side tool that needs no plugin must still work — proves the whole
  // tools/call path (SSE parse + text extraction) is fine.
  console.log("\n3b. tools/call high_level_overview (server-side, no plugin needed)")
  try {
    const res = await mcpCallTool("high_level_overview", {}, creds)
    console.log(`  ✓ ${res.text.length} chars of overview returned`)
  } catch (err) {
    reportFailure("high_level_overview", err, token)
    process.exitCode = 1
  }

  // ── 4. invalid-key path ──────────────────────────────────────────────────
  // Penpot does NOT validate the key on initialize/tools/list, so a bogus key
  // looks healthy until a plugin-dispatched tool call. What matters is that the
  // failure is a coded error with actionable guidance — never a stack trace, and
  // never the raw "Tool execution failed" text treated as a successful result.
  console.log("\n4. bogus key → a plugin-dispatched call must fail as a coded error")
  const bogusCreds = {
    url: composeMcpUrl(DEFAULT_MCP_URL, "definitely-not-a-real-key"),
    token: "definitely-not-a-real-key",
    customUrl: false,
  }
  try {
    const res = await mcpCallTool("execute_code", { code: "return 1" }, bogusCreds)
    console.log(`  ⚠ unexpectedly succeeded (${res.text.length} chars)`)
    process.exitCode = 1
  } catch (err) {
    if (err instanceof PenpotError) {
      console.log(`  ✓ coded: ${err.code}`)
      console.log(`    message: ${redact(err.message, "definitely-not-a-real-key").slice(0, 160)}`)
      console.log(`    hint: ${(err.hint ?? "").slice(0, 140)}…`)
      if (err.code === "AUTH_INVALID" || err.code === "PLUGIN_NOT_CONNECTED") {
        console.log(
          "    (both are correct answers here: Penpot reports a bad key and an unconnected tab with the same plugin-side message)",
        )
      }
    } else {
      reportFailure("bogus key", err, "definitely-not-a-real-key")
      process.exitCode = 1
    }
  }

  // ── 5. bad endpoint → DEPENDENCY_UNAVAILABLE ─────────────────────────────
  console.log("\n5. unreachable endpoint → DEPENDENCY_UNAVAILABLE")
  try {
    await mcpInitialize(
      { url: "http://127.0.0.1:9/mcp?userToken=x", token: "x", customUrl: true },
      { timeoutMs: 3000 },
    )
    console.log("  ⚠ unexpectedly succeeded")
  } catch (err) {
    if (err instanceof PenpotError) console.log(`  ✓ coded: ${err.code}`)
    else reportFailure("unreachable endpoint", err, "x")
  }

  console.log(`\nDone (server: ${serverInfo?.name} ${serverInfo?.version}).`)
}

main().catch((err: unknown) => {
  console.error("harness failed:", err instanceof Error ? err.message : String(err))
  process.exit(1)
})
