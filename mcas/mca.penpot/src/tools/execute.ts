/**
 * penpot-execute-code — the powerful, dangerous tool of mca.penpot.
 *
 * It runs arbitrary JavaScript against the Penpot Plugin API inside the user's
 * open design file. It is NOT read-only: the code can create, rename, move,
 * restyle or delete shapes. The description says so explicitly and asks the
 * agent to describe the change before applying it.
 */

import type { ToolConfig, ToolContext } from "@teros/mca-sdk"
import {
  assertToolAvailable,
  callMcpTool,
  requireMcpCredentials,
  requireString,
} from "./_mcp-helpers"

const VERSION = "1.0.0"

/** Arguments for penpot-execute-code. */
export interface PenpotExecuteCodeArgs {
  code: string
}

/**
 * penpot-execute-code — wrapper of `execute_code`.
 *
 * readOnlyHint is false on purpose: this mutates the user's design file.
 */
export const penpotExecuteCodeTool: ToolConfig<PenpotExecuteCodeArgs, unknown> = {
  description:
    "DESTRUCTIVE — runs arbitrary JavaScript in the Penpot Plugin API against the design file the user currently has open, and whatever the code changes is applied for real (create, rename, move, restyle, delete shapes). " +
    "This is not read-only. Before calling it, describe in one sentence what the code will change and, for anything beyond a trivial read, confirm with the user first; prefer small reversible steps over one big rewrite. " +
    "The code runs as the body of a function: it can `return` any JS value (no JSON.stringify needed) and that value comes back to you. `penpot` (the Plugin API), `penpotUtils` and a persistent `storage` object are in scope — use `storage` to keep intermediate results across calls. " +
    "Do not console.log what you also return (you would receive it twice). Read penpot-overview and penpot-api-info first so the API calls are correct: the Penpot API differs from Figma's.",
  parameters: {
    type: "object",
    properties: {
      code: {
        type: "string",
        description:
          "JavaScript to execute inside the plugin. Runs as a function body — use `return` to send a value back. `penpot`, `penpotUtils` and `storage` are available.",
      },
    },
    required: ["code"],
  },
  annotations: {
    version: VERSION,
    stability: "stable",
    readOnlyHint: false,
    openWorldHint: true,
    summary: "Run JavaScript against the Penpot Plugin API on the open design file.",
    group: "Design writing",
    intentTemplate: "Run code in the open Penpot design file",
  },
  handler: async (args: PenpotExecuteCodeArgs, context: ToolContext) => {
    const code = requireString("code", args.code)
    const creds = await requireMcpCredentials(context)
    await assertToolAvailable(creds, "execute_code")
    const result = await callMcpTool(creds, "execute_code", { code })
    return {
      result: parseMaybeJson(result.text),
      raw: result.text,
    }
  },
}

/**
 * Penpot returns whatever the code returned, serialized. Parse it when it is
 * JSON so agents get structure; keep raw text otherwise (or when the payload is
 * a bare scalar, which JSON.parse would turn into a surprising type).
 */
function parseMaybeJson(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.length === 0) return null
  const looksStructured = /^[[{]/.test(trimmed)
  if (!looksStructured) return trimmed
  try {
    return JSON.parse(trimmed)
  } catch (err) {
    // A structured-looking payload that does not parse is still useful as text;
    // log it so a systematic serialization bug is visible rather than silent.
    console.error(
      "[mca.penpot] execute_code returned JSON-looking text that failed to parse:",
      err instanceof Error ? err.message : String(err),
    )
    return trimmed
  }
}
