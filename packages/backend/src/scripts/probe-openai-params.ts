/**
 * Probe: does the OpenAI adapter speak correctly to every catalog model?
 *
 *   yarn workspace @teros/backend probe-openai-params
 *   yarn workspace @teros/backend probe-openai-params --model=gpt-6-sol
 *
 * WHY THIS EXISTS
 * On 2026-11-14 twelve of the fourteen `active` OpenAI models failed on the very
 * first user message: the adapter sent `max_tokens` + `temperature: 0.7` to
 * models that reject both. This script measures that claim through the REAL code
 * path - it builds `OpenAILLMAdapter` and calls `streamMessage`, so the
 * parameters under test are exactly the ones a user turn would send.
 *
 * It also replays the PRE-FIX payload (`max_tokens` + `temperature: 0.7`, with
 * the old `startsWith("o")` branch), so the before/after table is measured, not
 * remembered. A model counts as fixed only when the after column succeeds where
 * the before column failed.
 *
 * COST (this is a permanent, repeatable tool, so the price is stated up front)
 * Every run makes 4 real, billable calls per model: before/after x plain/tools.
 * With the 14 `active` models that is ~56 calls, each with a short prompt and a
 * 2048-token cap. It is cheap but it is NOT free, and it generates real usage.
 * Run it when the transport or the catalog changes, not on a schedule.
 *
 * Read-only against the provider: it never mutates anything upstream.
 */

import { readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { OpenAILLMAdapter, type ToolDefinition } from "@teros/core"
import { MODELS_OPENAI } from "../models/providers/openai"

/** Repo root = the cwd of `yarn workspace @teros/backend <script>` is the package. */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SECRET = join(REPO_ROOT, ".secrets/system/openai.json")
const ENDPOINT = "https://api.openai.com/v1/chat/completions"
const MAX_TOKENS = 2048 // small, but big enough that reasoning cannot eat it
// Per-call ceiling. Reasoning models can think for a long time; without this a
// single slow model stalls the whole run and leaves no partial evidence.
const CALL_TIMEOUT_MS = 90_000
const PROMPT = "Reply with the single word: ok"
// Annotated rather than `as const`: `as const` would make `required` readonly
// and `input_schema.type` literal, and neither satisfies ToolDefinition.
const TOOL: ToolDefinition = {
  name: "echo",
  description: "Echo a string back",
  input_schema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
}

type Result = { ok: true; toolCalls?: boolean } | { ok: false; detail: string }

function loadApiKey(): string {
  const raw = JSON.parse(readFileSync(SECRET, "utf8"))
  if (!raw.apiKey) throw new Error(`No apiKey in ${SECRET}`)
  return raw.apiKey
}

function selectedModels(argv: string[]) {
  const explicit = argv.find((a) => a.startsWith("--model="))?.split("=")[1]
  if (explicit) return MODELS_OPENAI.filter((m) => m.modelId === explicit)
  const all = argv.includes("--all")
  return MODELS_OPENAI.filter((m) => all || m.status === "active")
}

/** The exact payload the adapter sent BEFORE the fix. */
async function probeLegacy(apiKey: string, model: string, withTools: boolean): Promise<Result> {
  const body: any = {
    model,
    messages: [{ role: "user", content: PROMPT }],
    stream: false,
    temperature: 0.7,
  }
  // Mirror the old branch verbatim: o-series got max_completion_tokens.
  if (model.startsWith("o")) body.max_completion_tokens = MAX_TOKENS
  else body.max_tokens = MAX_TOKENS
  if (withTools) {
    body.tools = [{ type: "function", function: TOOL }]
    body.tool_choice = "auto"
  }

  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  })
  if (res.ok) return { ok: true }
  const json: any = await res.json().catch(() => ({}))
  return { ok: false, detail: `${res.status} ${json?.error?.message ?? "unknown"}` }
}

/** The payload the adapter sends NOW, through the real adapter. */
async function probeAdapter(apiKey: string, model: string, withTools: boolean): Promise<Result> {
  const adapter = new OpenAILLMAdapter({ apiKey, model, defaultMaxTokens: MAX_TOKENS })
  try {
    const res = await adapter.streamMessage({
      messages: [{ info: { role: "user" }, parts: [{ type: "text", text: PROMPT }] } as any],
      tools: withTools ? [TOOL] : undefined,
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      callbacks: {},
    })
    if ((res as any).metadata?.error) return { ok: false, detail: String((res as any).metadata.error) }
    return { ok: true, toolCalls: res.stopReason === "tool_calls" }
  } catch (error: any) {
    // Prefer the actionable technical message over the user-facing one.
    return { ok: false, detail: `${error?.message ?? error}` }
  }
}

function cell(r: Result): string {
  if (r.ok) return "OK"
  return `FAIL ${r.detail}`.replace(/\s+/g, " ").slice(0, 78)
}

async function main() {
  const apiKey = loadApiKey()
  const models = selectedModels(process.argv.slice(2))
  console.log(`Probing ${models.length} model(s) via the real adapter\n`)

  let fixedPlain = 0
  let fixedTools = 0
  let brokenPlain = 0

  for (const model of models) {
    const m = model.modelId
    const plainBefore = await probeLegacy(apiKey, m, false)
    const plainAfter = await probeAdapter(apiKey, m, false)
    const toolsBefore = await probeLegacy(apiKey, m, true)
    const toolsAfter = await probeAdapter(apiKey, m, true)

    if (!plainBefore.ok && plainAfter.ok) fixedPlain++
    if (!toolsBefore.ok && toolsAfter.ok) fixedTools++
    if (!plainAfter.ok) brokenPlain++

    // Printed as it is measured, not buffered to the end: a run that dies at
    // call 27 must still leave 27 calls of evidence behind.
    console.log(
      `\n${m}  [${model.status}]\n` +
        `  plain  before: ${cell(plainBefore)}\n` +
        `  plain  after : ${cell(plainAfter)}\n` +
        `  tools  before: ${cell(toolsBefore)}\n` +
        `  tools  after : ${cell(toolsAfter)}` +
        (toolsAfter.ok && toolsAfter.toolCalls ? "  (returned tool_calls)" : ""),
    )
  }

  console.log(
    `\nSUMMARY: plain ${fixedPlain} fixed / ${brokenPlain} still failing · tools ${fixedTools} fixed (of ${models.length} models)`,
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
