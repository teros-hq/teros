/**
 * Tests for the per-model /v1/chat/completions capability table and the parameter
 * plan it produces. No network, no SDK — `buildOpenAIChatParams` is pure.
 *
 * The table is the fix for a real outage: the old `modelName.startsWith("o")`
 * heuristic plus an unconditional `temperature: 0.7` returned a hard 400 on the
 * first message for 12 of the 14 active catalog models. Every expectation below
 * comes from a measured probe (see openai-model-capabilities.ts header), not from
 * reading OpenAI docs.
 *
 * Each test names the failure it pins, so a future reader can tell whether the
 * test is still worth keeping.
 */

import { beforeEach, describe, expect, it } from "bun:test"
import {
  buildOpenAIChatParams,
  DEFAULT_OPENAI_TEMPERATURE,
  getParamRepairCounts,
  recordParamRepair,
  recoverChatParams,
  resetParamRepairCounts,
  resolveOpenAIChatCapabilities,
} from "./openai-model-capabilities"

const TOOLS = true
const NO_TOOLS = false

function plan(model: string, opts: { temperature?: number; hasTools?: boolean } = {}) {
  return buildOpenAIChatParams({
    model,
    temperature: opts.temperature,
    maxTokens: 1024,
    hasTools: opts.hasTools ?? NO_TOOLS,
  })
}

describe("tokens — one field for every model", () => {
  // Pins cause #1 of the outage: GPT-5.4+/5.6/6 reject `max_tokens`
  // ("Unsupported parameter: 'max_tokens' is not supported with this model").
  it("always sends max_completion_tokens and never max_tokens", () => {
    for (const model of ["o3", "gpt-4.1", "gpt-5.4-nano", "gpt-5.5", "gpt-6-sol"]) {
      const { params } = plan(model)
      expect(params.max_completion_tokens).toBe(1024)
      expect(params).not.toHaveProperty("max_tokens")
    }
  })

  // Legacy models accept max_completion_tokens too, which is why the branch
  // could be deleted outright instead of made conditional.
  it("keeps legacy models on max_completion_tokens (verified accepted upstream)", () => {
    for (const legacy of ["gpt-4.1", "gpt-4.1-mini", "gpt-4o"]) {
      expect(plan(legacy).params.max_completion_tokens).toBe(1024)
    }
  })
})

describe("temperature — omitted when the model rejects it", () => {
  // Pins cause #2: "Unsupported value: 'temperature' does not support 0.7".
  it("omits temperature for GPT-6 / 5.6 / 5.5 / o3 / 5-mini", () => {
    const rejects = [
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-6.1-terra",
      "gpt-6-astra",
      "gpt-6.1-sol",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.5",
      "gpt-5-mini",
      "o3",
    ]
    for (const model of rejects) {
      const { params } = plan(model, { temperature: 0.7 })
      expect(params).not.toHaveProperty("temperature")
    }
  })

  it("sends custom temperature for the models that honour it", () => {
    const accepts = ["gpt-5.4-nano", "gpt-5.4", "gpt-5.4-mini", "gpt-5.2", "gpt-4.1", "gpt-4o"]
    for (const model of accepts) {
      expect(plan(model, { temperature: 0.3 }).params.temperature).toBe(0.3)
    }
  })

  it("falls back to the adapter default when the caller omits temperature", () => {
    expect(plan("gpt-4.1").params.temperature).toBe(DEFAULT_OPENAI_TEMPERATURE)
  })

  // The catalogue also declares defaults.temperature: 1 for these models. Those
  // values can never be sent (the parameter must be absent), so an explicit 1 is
  // not a user-visible loss and must NOT produce a warning.
  it("does not warn when the discarded value is the provider default (1)", () => {
    expect(plan("gpt-6-sol", { temperature: 1 }).warnings).toHaveLength(0)
  })

  // But silently dropping an explicit 0.5 IS a behaviour change on a deliberate
  // request, so it must be reported rather than swallowed.
  it("warns when an explicit non-default temperature is discarded", () => {
    const { warnings, params } = plan("gpt-6-sol", { temperature: 0.5 })
    expect(params).not.toHaveProperty("temperature")
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain("0.5")
  })
})

describe("tools + reasoning — the tri-state policy", () => {
  // Pins cause #4: the endpoint answers "Function tools with reasoning_effort are
  // not supported ... set reasoning_effort to 'none'".
  it("sends reasoning_effort:'none' for models that require it with tools", () => {
    for (const model of [
      "gpt-6-sol",
      "gpt-6-luna",
      "gpt-6.1-terra",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
    ]) {
      expect(plan(model, { hasTools: TOOLS }).params.reasoning_effort).toBe("none")
    }
  })

  // gpt-5.6-sol was missing from the brief's list of six; measured, it accepts
  // `none`. Getting this wrong silently removes tool support from an active model.
  it("includes gpt-5.6-sol in the reasoning:'none' group", () => {
    expect(plan("gpt-5.6-sol", { hasTools: TOOLS }).params.reasoning_effort).toBe("none")
  })

  // The regression that matters most: the naive fix ("send none whenever tools
  // are present") breaks the only three models that worked before.
  it("never sends reasoning_effort to legacy models that do not know the argument", () => {
    for (const legacy of ["gpt-4.1", "gpt-4.1-mini", "gpt-4o"]) {
      expect(plan(legacy, { hasTools: TOOLS }).params).not.toHaveProperty("reasoning_effort")
    }
  })

  // o3 / gpt-5-mini accept tools with the parameter absent, but reject `none`
  // (their floor is `minimal`) — so they must be `omit`, not `none`.
  it("omits reasoning_effort for o3 and gpt-5-mini, which reject 'none'", () => {
    for (const model of ["o3", "gpt-5-mini"]) {
      expect(plan(model, { hasTools: TOOLS }).params).not.toHaveProperty("reasoning_effort")
    }
  })

  it("does not send reasoning_effort when there are no tools", () => {
    for (const model of ["gpt-6-sol", "gpt-5.6-luna", "gpt-4.1"]) {
      expect(plan(model, { hasTools: NO_TOOLS }).params).not.toHaveProperty("reasoning_effort")
    }
  })

  // astra / 6.1-sol are a genuine Catch-22: without `none` the endpoint refuses
  // the tools, with `none` the model refuses the value. Fail clearly, don't 400.
  it("refuses tool use with an actionable error for astra / 6.1-sol", () => {
    for (const model of ["gpt-6-astra", "gpt-6.1-sol"]) {
      const result = plan(model, { hasTools: TOOLS })
      expect(result.fatalError).toBeTruthy()
      expect(result.fatalError).toContain("/v1/responses")
    }
  })

  it("still allows astra / 6.1-sol without tools", () => {
    for (const model of ["gpt-6-astra", "gpt-6.1-sol"]) {
      expect(plan(model, { hasTools: NO_TOOLS }).fatalError).toBeUndefined()
    }
  })
})

describe("models that chat/completions cannot serve at all", () => {
  // Their real error is "This is not a chat model", NOT "needs /v1/responses for
  // tools". Telling a user there is a path when there is none would be a lie.
  it("fails with the provider's own reason for responses-only / missing models", () => {
    const expected: Record<string, string> = {
      "gpt-5.4-pro": "Responses-only",
      "gpt-5.5-pro": "Responses-only",
      "o3-pro": "does not exist",
      "o4-mini": "deprecated",
    }
    for (const [model, fragment] of Object.entries(expected)) {
      expect(resolveOpenAIChatCapabilities(model).chatCompletions).toBe(false)
      const result = plan(model)
      expect(result.fatalError).toContain(fragment)
    }
  })

  // o4-mini's 404 says "has been deprecated"; o3-pro's says "does not exist".
  // Two different states — collapsing them loses information an operator needs.
  it("distinguishes deprecated from non-existent", () => {
    expect(plan("o4-mini").fatalError).toContain("deprecated")
    expect(plan("o3-pro").fatalError).not.toContain("deprecated")
  })
})

describe("unknown / dated model ids", () => {
  it("resolves a dated snapshot to its base entry", () => {
    expect(resolveOpenAIChatCapabilities("gpt-4o-2024-08-06").supportsCustomTemperature).toBe(true)
    expect(resolveOpenAIChatCapabilities("o3-2025-04-16").supportsCustomTemperature).toBe(false)
  })

  // Fine-tunes are never in the table. If the fallback stopped sending a custom
  // temperature, `ft:gpt-4o:...` would silently move from 0.7 to 1.0 — a real
  // quality change nobody would notice for weeks.
  it("keeps the historical permissive behaviour for unlisted models", () => {
    const ft = plan("ft:gpt-4o:acme:custom:abc123", { temperature: 0.7 })
    expect(ft.params.temperature).toBe(0.7)
    expect(ft.params.max_completion_tokens).toBe(1024)
  })

  it("treats an unknown o-series-looking id as temperature-rejecting", () => {
    expect(plan("o9-experimental", { temperature: 0.7 }).params).not.toHaveProperty("temperature")
  })

  it("matches the exact key over a shorter prefix", () => {
    // "gpt-5.4" is a prefix of "gpt-5.4-nano"; the longest key must win.
    expect(resolveOpenAIChatCapabilities("gpt-5.4-nano").supportsCustomTemperature).toBe(true)
  })
})

describe("recoverChatParams — repairing a 400 from the provider's own words", () => {
  const base = { model: "x", max_completion_tokens: 100 }

  it("renames max_tokens -> max_completion_tokens", () => {
    const r = recoverChatParams(
      { model: "x", max_tokens: 100 },
      "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
    )
    expect(r?.params).not.toHaveProperty("max_tokens")
    expect(r?.params.max_completion_tokens).toBe(100)
    expect(r?.signature).toBe("max_tokens_to_max_completion_tokens")
  })

  it("drops an unsupported temperature", () => {
    const r = recoverChatParams(
      { ...base, temperature: 0.7 },
      "Unsupported value: 'temperature' does not support 0.7 with this model.",
    )
    expect(r?.params).not.toHaveProperty("temperature")
    expect(r?.signature).toBe("temperature_dropped")
    expect(r?.before).toBe(0.7)
    expect(r?.after).toBeUndefined()
  })

  it("adds reasoning_effort:'none' when tools demand it", () => {
    const r = recoverChatParams(
      base,
      "Function tools with reasoning_effort are not supported for gpt-6-sol in /v1/chat/completions.",
    )
    expect(r?.params.reasoning_effort).toBe("none")
    expect(r?.signature).toBe("tools_need_reasoning_none")
  })

  it("removes reasoning_effort for legacy models that never knew it", () => {
    const r = recoverChatParams(
      { ...base, reasoning_effort: "none" },
      "Unrecognized request argument supplied: reasoning_effort",
    )
    expect(r?.params).not.toHaveProperty("reasoning_effort")
    expect(r?.signature).toBe("unknown_reasoning_arg")
  })

  it("removes reasoning_effort when the model rejects 'none'", () => {
    const r = recoverChatParams(
      { ...base, reasoning_effort: "none" },
      "Unsupported value: 'reasoning_effort' does not support 'none' with this model.",
    )
    expect(r?.params).not.toHaveProperty("reasoning_effort")
    expect(r?.signature).toBe("rejects_reasoning_none")
  })

  // Never mask an error we do not understand — a wrong "repair" on an unrelated
  // 400 could turn a clear message into a confusing retry.
  it("returns null for signatures it does not recognise", () => {
    expect(recoverChatParams(base, "Rate limit reached for requests")).toBeNull()
    expect(recoverChatParams(base, "Missing required parameter: 'messages'")).toBeNull()
  })

  it("returns null when the offending parameter is not even present", () => {
    // Nothing to repair: the message mentions max_tokens but the request has none.
    expect(
      recoverChatParams(base, "Unsupported parameter: 'max_tokens' is not supported with this model."),
    ).toBeNull()
  })
})

describe("aggregate repair counter — drift must stay visible", () => {
  beforeEach(() => resetParamRepairCounts())

  it("counts repairs per model and signature", () => {
    recordParamRepair("gpt-6-sol", "temperature_dropped")
    recordParamRepair("gpt-6-sol", "temperature_dropped")
    recordParamRepair("o3", "max_tokens_to_max_completion_tokens")

    const counts = getParamRepairCounts()
    expect(counts).toEqual([
      { model: "gpt-6-sol", signature: "temperature_dropped", count: 2 },
      { model: "o3", signature: "max_tokens_to_max_completion_tokens", count: 1 },
    ])
  })

  it("is empty before anything is repaired (zero means the table is accurate)", () => {
    expect(getParamRepairCounts()).toHaveLength(0)
  })

  it("returns a copy — callers cannot corrupt the internal state", () => {
    recordParamRepair("gpt-6-sol", "temperature_dropped")
    const first = getParamRepairCounts()
    first[0].count = 999
    expect(getParamRepairCounts()[0].count).toBe(1)
  })
})
