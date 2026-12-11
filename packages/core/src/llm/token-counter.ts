/**
 * Provider-aware token counter.
 *
 * Wraps `ai-tokenizer` (coder/ai-tokenizer, MIT) with a small mapping
 * provider → encoding. Replaces the legacy `chars/4` heuristic in
 * `PromptAnalyzer` with a BPE-aware count: 97%+ accuracy for Claude,
 * GPT-4/5 and OpenAI-family models; ~85-90% for OpenRouter / Ollama /
 * Zhipu / others (we fall back to `cl100k_base` which is the OpenAI BPE
 * that most modern LLMs approximate).
 *
 * Used ONLY for client-side estimation before the request. The actual
 * input token total comes from the provider response (`LLMResponse.usage`)
 * and is used as the source of truth for billing + a correction factor
 * to keep the per-category breakdown summing exactly to the real total.
 *
 * Tokenizers are cached per encoding (the cl100k/o200k/claude vocabularies
 * are 2-3 MB each on disk; instantiating once on demand is cheap, but we
 * keep a single instance per encoding to avoid GC churn).
 */

import Tokenizer, { models } from "ai-tokenizer"
import * as encoding from "ai-tokenizer/encoding"
import { isSubscriptionProvider, REMOVED_ANTHROPIC_OAUTH_TYPE, REMOVED_OPENAI_CODEX_OAUTH_TYPE } from "@teros/shared"
import { log } from "../logger"
import { lookupModelPrice, lookupModelPriceAt } from "./model-pricing"

type EncodingName = "claude" | "o200k_base" | "cl100k_base" | "p50k_base"

const tokenizers = new Map<EncodingName, Tokenizer>()

function getTokenizer(name: EncodingName): Tokenizer {
  let t = tokenizers.get(name)
  if (!t) {
    t = new Tokenizer(encoding[name])
    tokenizers.set(name, t)
  }
  return t
}

/**
 * Map a `LLMUsage.provider` value (or any provider string) to the closest
 * BPE encoding shipped with ai-tokenizer. Heuristic but stable; missing
 * providers fall back to `cl100k_base` which is the broadest OpenAI BPE.
 *
 * Justification by family:
 *   - claude:        Anthropic ships its own tokenizer ai-tokenizer mirrors.
 *   - o200k_base:    GPT-4o / GPT-5 / o-series (and a good approx for Gemini).
 *   - cl100k_base:   GPT-3.5/4, default fallback (covers OpenRouter / Ollama
 *                    for modern models with no specific info).
 *   - p50k_base:     Only the original Codex; we do not assign it by default to
 *                    anything — the Teros codex-oauth uses newer models.
 */
export function encodingForProvider(provider: string | undefined): EncodingName {
  switch (provider) {
    case "anthropic":
    case REMOVED_ANTHROPIC_OAUTH_TYPE:
      return "claude"
    case "openai":
    // Historical Codex subscription usage. The live provider is gone (PCRED-REQ-7).
    case "codex-oauth":
    case REMOVED_OPENAI_CODEX_OAUTH_TYPE:
    // `gemini` is a legacy alias; the canonical id is `google` (models.ts / registry).
    case "gemini":
    case "google":
      return "o200k_base"
    default:
      // openrouter / ollama / zhipu / zhipu-coding / fireworks / teros / helmcode /
      // cloudflare / unknown → classic OpenAI BPE
      return "cl100k_base"
  }
}

/**
 * Count tokens for a text using the encoding that best matches the
 * provider. `provider` undefined falls back to `cl100k_base`.
 *
 * Returns 0 for empty / null / undefined inputs (matches the previous
 * `estimateTokens` contract).
 */
export function countTokensForProvider(text: string | undefined, provider?: string): number {
  if (!text) return 0
  const enc = encodingForProvider(provider)
  const tokenizer = getTokenizer(enc)
  return tokenizer.count(text)
}

// ============================================================================
// Cost estimation
// ============================================================================

/**
 * Map a Teros provider id → the vendor namespace of the ai-tokenizer
 * pricing table (`<vendor>/<model>`). The provider id is the Teros logical/adapter
 * name; the aliases matter:
 *  - the canonical id is `google` (NOT `gemini`). Historical Codex usage keeps
 *    the OpenAI vendor so an explicit usage override can still price it.
 *  - `minimax` added: `minimax/minimax-m2` exists in the registry; it resolves if
 *    the served model matches, null if not.
 *
 * The multi-model OpenAI-compatible upstreams are NOT mapped (teros / fireworks /
 * together / cloudflare / zhipu-coding): they serve hosted models (kimi-k2.6, glm-5.2)
 * NEWER than the registry, so a per-provider mapping would give the price of a
 * different model (meaning-change bug). They are priced in `model-pricing.ts`
 * (owned) with a verified figure; unverified ones stay `null` → UI "—".
 *
 * EXCEPTION: `openrouter` has an explicit `case` in the switch that returns
 * `null` — it is NOT mapped to any ai-tokenizer vendor because OpenRouter serves
 * 400+ models from multiple vendors, and a per-provider mapping would give the price of a
 * different model. OpenRouter pricing is resolved exclusively via the
 * owned rules in `model-pricing.ts` (bug fix 2026-09-15).
 */
function inferVendor(provider: string | undefined): string | null {
  switch (provider) {
    case "anthropic":
    case REMOVED_ANTHROPIC_OAUTH_TYPE:
      return "anthropic"
    case "openai":
    case "codex-oauth":
    case REMOVED_OPENAI_CODEX_OAUTH_TYPE:
      return "openai"
    case "gemini":
    case "google":
      return "google"
    case "minimax":
      return "minimax"
    case "openrouter":
      // OpenRouter is pass-through; the owned rules in model-pricing.ts handle
      // the common cases. For the ai-tokenizer fallback, we can't pick a single
      // vendor because OpenRouter serves 400+ models. Return null — the owned
      // rules are the primary source. (bug fix 2026-09-15)
      return null
    default:
      return null
  }
}

/**
 * Resolve `provider/modelId` → entry in ai-tokenizer's `models` registry.
 * The library keys are `<vendor>/<model>` (e.g.
 * `anthropic/claude-sonnet-4.5`, `openai/gpt-5`). Teros uses different names
 * per adapter — this helper does a best-effort match.
 *
 * Returns null if there is no match — the caller must treat it as "unknown
 * cost" (UI shows "—") instead of lying with "$0".
 */
function resolveModelEntry(provider: string | undefined, modelId: string | undefined) {
  if (!provider || !modelId) return null
  const vendor = inferVendor(provider)
  if (!vendor) return null
  const candidates = [
    `${vendor}/${modelId}`,
    `${vendor}/${modelId.toLowerCase()}`,
  ]
  for (const key of candidates) {
    const entry = (models as Record<string, any>)[key]
    if (entry) return entry
  }
  return null
}

export interface CostBreakdownInput {
  provider?: string
  modelId?: string
  inputTokens: number
  outputTokens: number
  cachedReadTokens?: number
  cachedWriteTokens?: number
  /**
   * Authoritative billing model when the caller knows it (e.g. the `models`
   * doc). `subscription` → the cost is a flat plan, so we return null instead of
   * a per-token figure. When absent, the provider registry decides
   * (`isSubscriptionProvider`). TER-666 / A2.4.
   */
  billingType?: "usage" | "subscription"
  /**
   * Point in time for historical pricing resolution. When provided, the owned
   * pricing table is queried with `lookupModelPriceAt` so rules with
   * `effectiveFrom`/`effectiveTo` are honoured. When omitted, the current price
   * is used (same behaviour as before this field existed). Used by historical
   * re-calculation scripts.
   */
  at?: Date
}

/** Per-component USD cost, or null when there is no verified/meaningful price. */
export interface CostBreakdownUsd {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  total: number
}

/**
 * True when this call must NOT be priced per token: an explicit `subscription`
 * billingType, or a provider the registry marks as subscription-billed (GLM
 * Coding Plan, Claude Max / ChatGPT OAuth). Prevents phantom per-token cost on
 * flat plans. TER-666 / A2.4.
 */
function isSubscriptionBilling(input: CostBreakdownInput): boolean {
  if (input.billingType === "subscription") return true
  if (input.billingType === "usage") return false
  return isSubscriptionProvider(input.provider)
}

/**
 * Per-component USD cost from token counts + the resolved price. Single price
 * resolution shared by `estimateCostUsd` (session cost) and the `llm_usage`
 * writer so both agree. Teros-owned pricing wins (hosted rates for the served
 * catalog); ai-tokenizer is the fallback for the vendor-direct families it
 * covers. Returns null for subscription billing or when no price is found (the
 * caller shows "Subscription" / "—", never a fabricated `0`).
 *
 * NOTE: reasoning tokens are a SUBSET of output tokens and are already priced by
 * the output rate — they are deliberately NOT charged again here (the old
 * `calculateCosts` double-charged them). A2.1.
 * @spec PRICE-REQ-1
 * @spec PRICE-REQ-2
 */
/**
 * A catalog price with a real input and output rate, or null.
 * A missing input or output is unknown, not zero. A missing cache rate uses
 * the input rate, which is a published rate, not a fabricated zero.
 *
 * @spec PRICE-REQ-1
 */
export function catalogPriceOrNull(pricing: {
  input?: number | null
  output?: number | null
  input_cache_read?: number | null
  input_cache_write?: number | null
} | null | undefined): { input: number; output: number; cacheRead: number; cacheWrite: number } | null {
  if (!pricing) return null
  if (typeof pricing.input !== "number" || typeof pricing.output !== "number") return null
  return {
    input: pricing.input,
    output: pricing.output,
    cacheRead: typeof pricing.input_cache_read === "number" ? pricing.input_cache_read : pricing.input,
    cacheWrite: typeof pricing.input_cache_write === "number" ? pricing.input_cache_write : pricing.input,
  }
}

export interface MissingPriceNotice {
  provider?: string
  modelId?: string
}

const reportedMissingPrices = new Set<string>()
let missingPriceReporter: ((notice: MissingPriceNotice) => void) | null = null

/**
 * Receives each unpriced model once. The backend points this at its error
 * reporter so a registered Sentry adapter hears it. Core still logs.
 *
 * @spec PRICE-REQ-2
 */
export function setMissingPriceReporter(reporter: ((notice: MissingPriceNotice) => void) | null): void {
  missingPriceReporter = reporter
}

/** Test hook. Production never clears the set. */
export function clearMissingPriceReports(): void {
  reportedMissingPrices.clear()
}

function reportMissingPrice(provider: string | undefined, modelId: string | undefined): void {
  const key = `${provider ?? ""}:${modelId ?? ""}`
  if (reportedMissingPrices.has(key)) return
  reportedMissingPrices.add(key)
  log.error("Pricing", "No price for model", undefined, { provider, modelId })
  try {
    missingPriceReporter?.({ provider, modelId })
  } catch {
    // The cost estimate must still return null if the reporter fails.
  }
}

export function estimateCostBreakdownUsd(input: CostBreakdownInput): CostBreakdownUsd | null {
  if (isSubscriptionBilling(input)) return null
  const owned = input.at
    ? lookupModelPriceAt(input.provider, input.modelId, input.at)
    : lookupModelPrice(input.provider, input.modelId)
  let price: { input: number; output: number; cacheRead: number; cacheWrite: number } | null = null
  if (owned) {
    // No separate cache-write rate upstream → charge writes at the input rate.
    price = { input: owned.input, output: owned.output, cacheRead: owned.cacheRead ?? owned.input, cacheWrite: owned.input }
  } else {
    const entry = resolveModelEntry(input.provider, input.modelId)
    price = catalogPriceOrNull(entry?.pricing)
  }
  if (!price) {
    reportMissingPrice(input.provider, input.modelId)
    return null
  }
  const costInput = input.inputTokens * price.input
  const costOutput = input.outputTokens * price.output
  const costCacheRead = (input.cachedReadTokens ?? 0) * price.cacheRead
  const costCacheWrite = (input.cachedWriteTokens ?? 0) * price.cacheWrite
  return {
    input: costInput,
    output: costOutput,
    cacheRead: costCacheRead,
    cacheWrite: costCacheWrite,
    total: costInput + costOutput + costCacheRead + costCacheWrite,
  }
}

/**
 * Estimate total USD cost from token counts + provider+model lookup. Returns
 * `null` if there is no pricing for the given pair or if it is a subscription (the caller must
 * propagate it as "—"/"Subscription", NOT as `0`).
 */
export function estimateCostUsd(input: CostBreakdownInput): number | null {
  return estimateCostBreakdownUsd(input)?.total ?? null
}
