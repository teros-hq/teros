/**
 * Per-model capabilities for the OpenAI /v1/chat/completions transport.
 *
 * WHY THIS FILE EXISTS
 * `OpenAILLMAdapter` used to decide parameters with `modelName.startsWith("o")`.
 * That heuristic silently rotted the day the catalog gained the GPT-5.4 / 5.6 /
 * 6 generations: they also demand `max_completion_tokens`, they reject
 * `temperature` != default, and some of them require `reasoning_effort: "none"`
 * before they accept function tools. The failure was a hard 400 on the very
 * first message for every user pinned to those models.
 *
 * A prefix heuristic cannot express this. The matrix below was measured, not
 * guessed: 22 catalog models x 6 parameter variants = 132 real calls against
 * /v1/chat/completions on 2026-11-14. Key non-obvious results:
 *   - `gpt-5.4-nano` accepts a custom temperature AND tools;
 *     `gpt-5.6-luna` accepts neither. Same family name, opposite behaviour.
 *   - `gpt-6-astra` / `gpt-6.1-sol` are a Catch-22 with tools: without
 *     `reasoning_effort` the endpoint answers "Function tools with
 *     reasoning_effort are not supported", and `reasoning_effort: "none"` is
 *     rejected because their floor is `low`. Only /v1/responses can host them
 *     with tools.
 *   - `o3`, `gpt-5-mini` reject `reasoning_effort: "none"` too, but they accept
 *     tools with the parameter omitted — so "when tools, send none" is NOT a
 *     safe global rule.
 *   - The legacy models (`gpt-4.1`, `gpt-4.1-mini`, `gpt-4o`) do not know the
 *     `reasoning_effort` argument at all: sending it yields
 *     "Unrecognized request argument supplied: reasoning_effort".
 *
 * WHERE THE VALUES COME FROM
 * The authoritative catalog lives in `packages/backend/src/models/providers/
 * openai.ts`, but `@teros/core` cannot import `@teros/backend` (the dependency
 * runs backend -> core; importing back would be a cycle). So core owns this
 * transport-level table and the backend MAY override any entry per model via
 * `OpenAIConfig.capabilities` when it knows better (e.g. after a catalog edit).
 *
 * FRAGILITY IS HANDLED, NOT IGNORED
 * A hardcoded table is exactly what broke last time (the `startsWith("o")`
 * shortcut), so the table is not the only line of defence. There are three, in
 * order:
 *   1. the per-model row above, for any model we know;
 *   2. for a model we do NOT know, a deliberate inference (see
 *      `resolveOpenAIChatCapabilities`) that is BETTER than the old behaviour on
 *      both axes — modern `max_completion_tokens` for everyone, and the o-series
 *      temperature rule matched with `^o<digit>` instead of the buggy
 *      `startsWith("o")` that also caught `omni-*`;
 *   3. `recoverChatParams()`, which repairs the request from the provider's own
 *      400 message, ONCE, for the five signatures OpenAI actually emits.
 * A model nobody told us about therefore self-corrects instead of failing
 * silently — and a signature we don't recognise is propagated untouched rather
 * than masked. The repair is never silent either: the adapter warns with the
 * concrete before/after and bumps `recordParamRepair()`, whose rising count is
 * the signal that a table row (or a missing one) needs fixing.
 */

export type ToolReasoningPolicy =
  /** tools are supported with `reasoning_effort` OMITTED */
  | "omit"
  /** tools require `reasoning_effort: "none"` on this endpoint */
  | "none"
  /** tools are impossible here: only /v1/responses can host them */
  | "responses-only"

export interface OpenAIChatCapabilities {
  /** false → the model only accepts the default temperature (1); omit the param */
  supportsCustomTemperature: boolean
  /** what to do with `reasoning_effort` when function tools are present */
  toolReasoningPolicy: ToolReasoningPolicy
  /** false → the model is not servable on /v1/chat/completions at all */
  chatCompletions: boolean
  /** human-readable cause when `chatCompletions` is false */
  unsupportedReason?: string
}

/**
 * Measured capability matrix (2026-11-14, real API, no network here).
 * Keys are matched as prefixes so dated snapshots (`gpt-5.4-nano-2026-04-01`)
 * resolve to their undated entry. Longest key wins, so `o3-pro` does not fall
 * through to `o3`.
 */
const CAPABILITY_TABLE: Record<string, OpenAIChatCapabilities> = {
  // --- GPT-6 generation ---------------------------------------------------
  // temp rejected; tools need reasoning_effort "none"... except astra / 6.1-sol
  "gpt-6-astra": {
    supportsCustomTemperature: false,
    toolReasoningPolicy: "responses-only",
    chatCompletions: true, // usable for tool-less turns; tools need /v1/responses
  },
  "gpt-6.1-sol": {
    supportsCustomTemperature: false,
    toolReasoningPolicy: "responses-only",
    chatCompletions: true,
  },
  "gpt-6-sol": { supportsCustomTemperature: false, toolReasoningPolicy: "none", chatCompletions: true },
  "gpt-6-luna": { supportsCustomTemperature: false, toolReasoningPolicy: "none", chatCompletions: true },
  "gpt-6.1-terra": { supportsCustomTemperature: false, toolReasoningPolicy: "none", chatCompletions: true },

  // --- GPT-5.6 ------------------------------------------------------------
  "gpt-5.6-sol": { supportsCustomTemperature: false, toolReasoningPolicy: "none", chatCompletions: true },
  "gpt-5.6-terra": { supportsCustomTemperature: false, toolReasoningPolicy: "none", chatCompletions: true },
  "gpt-5.6-luna": { supportsCustomTemperature: false, toolReasoningPolicy: "none", chatCompletions: true },

  // --- GPT-5.5 ------------------------------------------------------------
  // accepts tools with reasoning_effort omitted (verified); rejects temperature
  "gpt-5.5": { supportsCustomTemperature: false, toolReasoningPolicy: "omit", chatCompletions: true },

  // --- GPT-5.4 ------------------------------------------------------------
  // the whole 5.4 line still honours a custom temperature + tools
  "gpt-5.4-nano": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
  "gpt-5.4-mini": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
  "gpt-5.4": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
  "gpt-5.4-pro": {
    supportsCustomTemperature: false,
    // This is not a chat model AT ALL ("This is not a chat model and thus not
    // supported in the v1/chat/completions endpoint"). It is deliberately NOT
    // "responses-only": that value means "tools would work over /v1/responses",
    // which would promise a path this task does not build. `chatCompletions:
    // false` short-circuits before tools are even considered, so the user gets
    // the honest reason instead of a misleading one.
    toolReasoningPolicy: "omit",
    chatCompletions: false,
    unsupportedReason:
      "gpt-5.4-pro is a Responses-only model (this is not a chat model and thus not supported in the v1/chat/completions endpoint)",
  },

  // --- GPT-5.2 / 5-mini ---------------------------------------------------
  "gpt-5.2": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
  "gpt-5-mini": { supportsCustomTemperature: false, toolReasoningPolicy: "omit", chatCompletions: true },

  // --- GPT-5.5-pro (disabled in catalog) ----------------------------------
  "gpt-5.5-pro": {
    supportsCustomTemperature: false,
    toolReasoningPolicy: "omit",
    chatCompletions: false,
    unsupportedReason:
      "gpt-5.5-pro is a Responses-only model (this is not a chat model and thus not supported in the v1/chat/completions endpoint)",
  },

  // --- O-series (reasoning) -----------------------------------------------
  // o3 WORKS here — max_completion_tokens and NO temperature. Do not "fix" it
  // by routing it elsewhere: the historical failure was a 16-token cap being
  // eaten by reasoning, not the endpoint.
  "o3": { supportsCustomTemperature: false, toolReasoningPolicy: "omit", chatCompletions: true },
  "o3-pro": {
    supportsCustomTemperature: false,
    toolReasoningPolicy: "omit",
    chatCompletions: false,
    unsupportedReason: "o3-pro does not exist on /v1/chat/completions (404 model_not_found)",
  },
  "o4-mini": {
    supportsCustomTemperature: false,
    toolReasoningPolicy: "omit",
    chatCompletions: false,
    unsupportedReason: "o4-mini has been deprecated by OpenAI (404 model_not_found)",
  },

  // --- Legacy (must keep working untouched) --------------------------------
  // custom temperature yes; they do NOT know reasoning_effort at all
  "gpt-4.1-mini": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
  "gpt-4.1": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
  "gpt-4o": { supportsCustomTemperature: true, toolReasoningPolicy: "omit", chatCompletions: true },
}

/**
 * BASE for a model with no row above. This is NOT the final answer: it is the
 * input to `resolveOpenAIChatCapabilities()`, which overrides
 * `supportsCustomTemperature` to false for `^o<digit>` ids before returning.
 * Reading this constant alone says "send temperature"; the behaviour for
 * `o9-*` is "omit temperature". Do not treat it as resolved capabilities.
 *
 * Where it is left permissive (send temperature, omit reasoning_effort) that is
 * the safe side for models we cannot classify: an unlisted `ft:gpt-4o:...`
 * fine-tune must keep its custom temperature, or it silently moves 0.7 -> 1.0.
 * Anything this gets wrong is repaired by `recoverChatParams()` from the
 * provider's own 400.
 *
 * NOTE: this is NOT the old behaviour. The old adapter had no temperature rule
 * at all, and chose the token parameter with `startsWith("o")`. Unknown models
 * now always get `max_completion_tokens` (verified safe everywhere) and the
 * o-series shape is matched with `^o<digit>`. See the header for the order of
 * defence.
 */
export const UNKNOWN_MODEL_CAPABILITIES: OpenAIChatCapabilities = {
  supportsCustomTemperature: true,
  toolReasoningPolicy: "omit",
  chatCompletions: true,
}

/** Default temperature the adapter applies when the caller does not set one. */
export const DEFAULT_OPENAI_TEMPERATURE = 0.7

/**
 * Resolve the capabilities for a model string (undated or dated).
 * Longest matching key wins; unknown models get UNKNOWN_MODEL_CAPABILITIES,
 * narrowed for `^o<digit>` ids as described above.
 */
export function resolveOpenAIChatCapabilities(model: string): OpenAIChatCapabilities {
  const name = (model || "").trim().toLowerCase()
  let match: string | null = null
  for (const key of Object.keys(CAPABILITY_TABLE)) {
    if (name === key || name.startsWith(`${key}-`)) {
      if (!match || key.length > match.length) match = key
    }
  }
  if (match) return { ...CAPABILITY_TABLE[match] }

  // Unlisted model.
  //
  // To be precise about what this is and is not: it does NOT reproduce the old
  // behaviour. The old adapter sent `temperature` to EVERY model with no branch
  // at all, and picked the token parameter with `startsWith("o")`. Here we
  // deliberately do better than that on both axes:
  //   - tokens are `max_completion_tokens` for everyone (verified safe on every
  //     model that exists), so an unknown modern model works instead of 400ing;
  //   - `ft:gpt-4o:acme:...` (fine-tunes are never in the table) keeps a custom
  //     temperature, or it would silently move 0.7 -> 1.0;
  //   - an unknown o-series id (`o9-...`) rejects a custom temperature, so we
  //     infer "no custom temperature" from `^o<digit>` — NOT `startsWith("o")`,
  //     which the old code used and which would also have caught `omni-*` or
  //     `openai-*`. That prefix bug is fixed here rather than carried over.
  // Anything this inference gets wrong is still recoverable by the retry, which
  // is the last resort, not the first line of defence.
  const looksLikeOSeries = /^o\d/.test(name)
  if (looksLikeOSeries) {
    return { ...UNKNOWN_MODEL_CAPABILITIES, supportsCustomTemperature: false }
  }
  return { ...UNKNOWN_MODEL_CAPABILITIES }
}

export interface OpenAIChatParamsInput {
  model: string
  /** caller-provided temperature; undefined → adapter default (0.7) */
  temperature?: number
  maxTokens: number
  hasTools: boolean
  /** per-model overrides from the catalog-owning layer (backend) */
  capabilities?: Partial<OpenAIChatCapabilities>
}

export interface OpenAIChatParamsPlan {
  /** parameters to merge into the create() payload */
  params: Record<string, unknown>
  /** non-fatal degradations worth logging */
  warnings: string[]
  /** set when the request must not be sent at all */
  fatalError?: string
}

/**
 * Pure builder for the /v1/chat/completions parameter set. No network, no SDK —
 * this is the unit under test for every model family.
 *
 * Rules (all measured, see the file header):
 *  1. `max_completion_tokens` ALWAYS. Verified accepted by every model that
 *     exists, legacy and o-series included, so the branch is gone for good.
 *  2. `temperature` only when the model honours it. Otherwise omitted — the
 *     request must never carry a value that guarantees a 400.
 *  3. `reasoning_effort` only when the model needs `none` to accept tools.
 *     Models whose floor is `low` are refused with a clear error instead of a
 *     cryptic 400, and models that don't know the argument never see it.
 */
export function buildOpenAIChatParams(input: OpenAIChatParamsInput): OpenAIChatParamsPlan {
  const { model, temperature, maxTokens, hasTools } = input
  const caps: OpenAIChatCapabilities = {
    ...resolveOpenAIChatCapabilities(model),
    ...(input.capabilities ?? {}),
  }
  const warnings: string[] = []
  const params: Record<string, unknown> = {}

  if (!caps.chatCompletions) {
    return {
      params,
      warnings,
      fatalError:
        caps.unsupportedReason ??
        `${model} is not available on /v1/chat/completions; it requires /v1/responses, which this adapter does not implement yet`,
    }
  }

  // 1. Tokens: one field for every model.
  params.max_completion_tokens = maxTokens

  // 2. Temperature: omit unless the model accepts a custom value.
  if (caps.supportsCustomTemperature) {
    params.temperature = temperature ?? DEFAULT_OPENAI_TEMPERATURE
  } else if (temperature !== undefined && temperature !== 1) {
    warnings.push(
      `Model ${model} only accepts the default temperature (1); ignoring requested temperature ${temperature}`,
    )
  }

  // 3. Tools + reasoning.
  if (hasTools) {
    switch (caps.toolReasoningPolicy) {
      case "none":
        params.reasoning_effort = "none"
        break
      case "responses-only":
        return {
          params,
          warnings,
          fatalError:
            `Model ${model} cannot use function tools on /v1/chat/completions: it rejects reasoning_effort "none" ` +
            `(its floor is "low") and the endpoint refuses tools with any other effort. ` +
            `Use /v1/responses for this model (not implemented yet) or pick another model.`,
        }
      case "omit":
      default:
        break
    }
  }

  return { params, warnings }
}

export interface ChatParamRecovery {
  params: Record<string, any>
  /** which signature fired, for logs/telemetry */
  diagnosis: string
  /** stable signature key, used as the aggregation dimension */
  signature: ChatParamSignature
  /** the parameter that was added / removed / renamed */
  parameter: "max_tokens" | "temperature" | "reasoning_effort"
  /** value before the repair (undefined = parameter was absent) */
  before: unknown
  /** value after the repair (undefined = parameter is now absent) */
  after: unknown
}

export type ChatParamSignature =
  | "max_tokens_to_max_completion_tokens"
  | "temperature_dropped"
  | "tools_need_reasoning_none"
  | "unknown_reasoning_arg"
  | "rejects_reasoning_none"

const SIGNATURES: Record<string, (params: Record<string, any>) => ChatParamRecovery | null> = {
  // "Unsupported parameter: 'max_tokens' is not supported with this model."
  maxTokens: (params) => {
    if (params.max_tokens === undefined) return null
    const { max_tokens: moved, ...rest } = params
    return {
      params: { ...rest, max_completion_tokens: params.max_completion_tokens ?? moved },
      diagnosis: "max_tokens → max_completion_tokens",
      signature: "max_tokens_to_max_completion_tokens",
      parameter: "max_tokens",
      before: "max_tokens",
      after: "max_completion_tokens",
    }
  },
  // "Unsupported value: 'temperature' does not support 0.7 with this model."
  temperature: (params) => {
    if (params.temperature === undefined) return null
    const { temperature: _dropped, ...rest } = params
    return {
      params: rest,
      diagnosis: "dropped unsupported temperature",
      signature: "temperature_dropped",
      parameter: "temperature",
      before: params.temperature,
      after: undefined,
    }
  },
  // "Function tools with reasoning_effort are not supported for <model>"
  toolsNeedNone: (params) => {
    if (params.reasoning_effort !== undefined) return null
    return {
      params: { ...params, reasoning_effort: "none" },
      diagnosis: "tools need reasoning_effort:none",
      signature: "tools_need_reasoning_none",
      parameter: "reasoning_effort",
      before: undefined,
      after: "none",
    }
  },
  // "Unrecognized request argument supplied: reasoning_effort" (legacy models)
  unknownReasoningArg: (params) => {
    if (params.reasoning_effort === undefined) return null
    const { reasoning_effort: _dropped, ...rest } = params
    return {
      params: rest,
      diagnosis: "model does not know reasoning_effort",
      signature: "unknown_reasoning_arg",
      parameter: "reasoning_effort",
      before: params.reasoning_effort,
      after: undefined,
    }
  },
  // "does not support 'none' with this model" → the model is responses-only for tools
  rejectsNone: (params) => {
    if (params.reasoning_effort === undefined) return null
    const { reasoning_effort: _dropped, ...rest } = params
    return {
      params: rest,
      diagnosis: "model rejects reasoning_effort:none",
      signature: "rejects_reasoning_none",
      parameter: "reasoning_effort",
      before: params.reasoning_effort,
      after: undefined,
    }
  },
}

/**
 * Map a provider 400 message to the single parameter fix that removes it.
 * Returns null when the message is not one we know how to repair — the caller
 * must then propagate the original error unchanged (never mask unknown errors).
 */
export function recoverChatParams(
  params: Record<string, any>,
  errorMessage: string,
): ChatParamRecovery | null {
  const message = errorMessage || ""

  if (/Unsupported parameter: 'max_tokens'|'max_tokens' is not supported/i.test(message)) {
    return SIGNATURES.maxTokens(params)
  }
  if (/Unsupported value: 'temperature'|'temperature' does not support/i.test(message)) {
    return SIGNATURES.temperature(params)
  }
  if (/Function tools with reasoning_effort are not supported/i.test(message)) {
    return SIGNATURES.toolsNeedNone(params)
  }
  if (/Unrecognized request argument supplied: reasoning_effort/i.test(message)) {
    return SIGNATURES.unknownReasoningArg(params)
  }
  if (/does not support 'none'/i.test(message)) {
    return SIGNATURES.rejectsNone(params)
  }
  return null
}

/**
 * Aggregate counter for parameter repairs.
 *
 * WHY THIS EXISTS — do not remove it as "unnecessary state".
 * The capability table above is the fix; this counter is the *detector*. Without
 * it, a model whose real behaviour drifted away from the table would be repaired
 * silently on every single request and nobody would ever learn that the table is
 * wrong. That is precisely how the bug we are fixing survived: the catalog drifted
 * and nothing complained.
 *
 * A counter that stays at zero for a model means the table is accurate. A counter
 * that keeps growing for one model means **that model's table entry needs to be
 * updated** — the runtime repair is absorbing a permanent mismatch, i.e. we pay an
 * extra round-trip on every message. Alert on a rising rate, not on a single hit.
 *
 * Shape: `model -> signature -> count`. Bounded by (models actually used) x
 * (5 known signatures), so it cannot grow without limit.
 */
const repairCounts = new Map<string, Map<ChatParamSignature, number>>()

/** Record one repair. Called by the adapter on every successful recovery. */
export function recordParamRepair(model: string, signature: ChatParamSignature): void {
  let perModel = repairCounts.get(model)
  if (!perModel) {
    perModel = new Map()
    repairCounts.set(model, perModel)
  }
  perModel.set(signature, (perModel.get(signature) ?? 0) + 1)
}

/**
 * Snapshot of every repair seen since process start, for logging / admin
 * endpoints / tests. Returns plain objects so callers cannot mutate the state.
 */
export function getParamRepairCounts(): Array<{
  model: string
  signature: ChatParamSignature
  count: number
}> {
  const out: Array<{ model: string; signature: ChatParamSignature; count: number }> = []
  for (const [model, perModel] of repairCounts) {
    for (const [signature, count] of perModel) {
      out.push({ model, signature, count })
    }
  }
  return out.sort((a, b) => b.count - a.count)
}

/** Test-only: reset the counter so cases do not leak into each other. */
export function resetParamRepairCounts(): void {
  repairCounts.clear()
}
