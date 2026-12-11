/**
 * token-counter tests (TER-458).
 *
 * Pure function that feeds billing + UI. The CRITICAL contract:
 * estimateCostUsd returns `null` (NOT 0) when there is no pricing — a 0 would
 * lie to the user saying "free". Covers encodingForProvider (BPE per
 * family), countTokensForProvider and resolveModelEntry (via estimateCostUsd:
 * direct match, lowercase, substring, and the failures).
 *
 * Pricing values anchored to ai-tokenizer 1.x (verified with a probe):
 *   anthropic/claude-3-haiku → input 2.5e-7, output 1.25e-6,
 *   input_cache_read 3e-8, input_cache_write 3e-7  ($/token).
 */

import { describe, expect, it } from 'bun:test';
import {
  catalogPriceOrNull,
  clearMissingPriceReports,
  countTokensForProvider,
  encodingForProvider,
  estimateCostBreakdownUsd,
  estimateCostUsd,
  setMissingPriceReporter,
} from './token-counter';

// ─────────────────────────────────────────────────────────────────────────────
// encodingForProvider — mapeo provider → BPE
// ─────────────────────────────────────────────────────────────────────────────

describe('encodingForProvider', () => {
  it('anthropic family → claude encoding', () => {
    expect(encodingForProvider('anthropic')).toBe('claude');
    expect(encodingForProvider('anthropic-oauth')).toBe('claude');
  });

  it('openai / codex-oauth / gemini → o200k_base', () => {
    expect(encodingForProvider('openai')).toBe('o200k_base');
    expect(encodingForProvider('codex-oauth')).toBe('o200k_base');
    expect(encodingForProvider('gemini')).toBe('o200k_base');
  });

  it('canonical aliases openai-codex-oauth / google → o200k_base (GAP 3a)', () => {
    // The canonical ids that agentConfig.llm.provider persists — they used to fall to
    // the cl100k fallback because the function only checked the legacy aliases.
    expect(encodingForProvider('openai-codex-oauth')).toBe('o200k_base');
    expect(encodingForProvider('google')).toBe('o200k_base');
  });

  it('everything else (incl. undefined) → cl100k_base fallback', () => {
    expect(encodingForProvider('openrouter')).toBe('cl100k_base');
    expect(encodingForProvider('ollama')).toBe('cl100k_base');
    expect(encodingForProvider('zhipu')).toBe('cl100k_base');
    expect(encodingForProvider('teros')).toBe('cl100k_base');
    expect(encodingForProvider(undefined)).toBe('cl100k_base');
    expect(encodingForProvider('made-up-provider')).toBe('cl100k_base');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// countTokensForProvider
// ─────────────────────────────────────────────────────────────────────────────

describe('countTokensForProvider', () => {
  it('empty / undefined / null → 0 (preserves the estimateTokens contract)', () => {
    expect(countTokensForProvider('')).toBe(0);
    expect(countTokensForProvider(undefined)).toBe(0);
    expect(countTokensForProvider(undefined, 'anthropic')).toBe(0);
  });

  it('counts a known string with the claude BPE (verified value)', () => {
    expect(countTokensForProvider('hello world', 'anthropic')).toBe(2);
  });

  it('BPE compresses repeated chars far below chars/4', () => {
    // 40 x's → 2 tokens with BPE (chars/4 would give 10).
    expect(countTokensForProvider('x'.repeat(40), 'anthropic')).toBe(2);
  });

  it('count is a positive integer for non-trivial text', () => {
    const n = countTokensForProvider('The quick brown fox jumps over the lazy dog', 'openai');
    expect(Number.isInteger(n)).toBe(true);
    expect(n).toBeGreaterThan(0);
  });

  it('undefined provider still counts (cl100k fallback), not 0 for real text', () => {
    expect(countTokensForProvider('hello world')).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// estimateCostUsd — the null-NOT-0 contract
// ─────────────────────────────────────────────────────────────────────────────

describe('estimateCostUsd — null when no pricing (NOT 0)', () => {
  it('returns null when provider is missing', () => {
    expect(estimateCostUsd({ modelId: 'claude-3-haiku', inputTokens: 1000, outputTokens: 0 })).toBeNull();
  });

  it('returns null when modelId is missing', () => {
    expect(estimateCostUsd({ provider: 'anthropic', inputTokens: 1000, outputTokens: 0 })).toBeNull();
  });

  it('returns null for an unknown vendor (openrouter/ollama/etc. — not in the registry map)', () => {
    expect(
      estimateCostUsd({ provider: 'openrouter', modelId: 'deepseek/deepseek-chat', inputTokens: 1000, outputTokens: 0 }),
    ).toBeNull();
  });

  it('returns null for a known vendor but non-existent model (no fuzzy garbage match)', () => {
    expect(
      estimateCostUsd({ provider: 'anthropic', modelId: 'totally-made-up-model-xyz', inputTokens: 1000, outputTokens: 0 }),
    ).toBeNull();
  });

  it('NEVER returns 0 to signal "unknown" — null is the only unknown sentinel', () => {
    const result = estimateCostUsd({ provider: 'made-up', modelId: 'x', inputTokens: 999999, outputTokens: 999999 });
    expect(result).toBeNull();
    expect(result).not.toBe(0);
  });
});

describe('estimateCostUsd — real pricing math (anthropic/claude-3-haiku)', () => {
  const IN = 2.5e-7;
  const OUT = 1.25e-6;
  const CACHE_READ = 3e-8;
  const CACHE_WRITE = 3e-7;

  it('input + output cost (direct model match)', () => {
    const cost = estimateCostUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 1000,
      outputTokens: 500,
    });
    expect(cost).toBeCloseTo(1000 * IN + 500 * OUT, 12);
  });

  it('adds cache read + cache write when present', () => {
    const cost = estimateCostUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 1000,
      outputTokens: 500,
      cachedReadTokens: 2000,
      cachedWriteTokens: 100,
    });
    expect(cost).toBeCloseTo(
      1000 * IN + 500 * OUT + 2000 * CACHE_READ + 100 * CACHE_WRITE,
      12,
    );
  });

  it('zero tokens → zero cost (but a real number, distinct from the null-unknown case)', () => {
    const cost = estimateCostUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 0,
      outputTokens: 0,
    });
    expect(cost).toBe(0);
    expect(cost).not.toBeNull();
  });

  it('cache tokens default to 0 contribution when omitted', () => {
    const without = estimateCostUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 100,
      outputTokens: 100,
    });
    const withZeroCache = estimateCostUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 100,
      outputTokens: 100,
      cachedReadTokens: 0,
      cachedWriteTokens: 0,
    });
    expect(without).toBe(withZeroCache);
  });
});

describe('estimateCostUsd — resolveModelEntry matching strategies', () => {
  it('exact vendor/model key match', () => {
    expect(
      estimateCostUsd({ provider: 'anthropic', modelId: 'claude-3-opus', inputTokens: 1, outputTokens: 0 }),
    ).toBeGreaterThan(0);
  });

  it('[PRICE-AC-1] a partial model id is not matched as a substring of a catalog key', () => {
    expect(
      estimateCostUsd({
        provider: 'anthropic',
        modelId: 'claude-opus',
        inputTokens: 1000,
        outputTokens: 0,
      }),
    ).toBeNull();
  });

  it('openai vendor inference resolves gpt-4o pricing', () => {
    expect(
      estimateCostUsd({ provider: 'openai', modelId: 'gpt-4o', inputTokens: 1000, outputTokens: 0 }),
    ).toBeGreaterThan(0);
  });

  it('gemini maps to the google vendor', () => {
    const cost = estimateCostUsd({
      provider: 'gemini',
      modelId: 'gemini-2.5-pro',
      inputTokens: 1000,
      outputTokens: 0,
    });
    // If the key exists in the registry, > 0; if not, null. Never a spurious 0.
    expect(cost === null || cost > 0).toBe(true);
  });

  // GAP 3a: the CANONICAL ids that agentConfig.llm.provider persists — they used to
  // resolve null despite having pricing in the registry. Models anchored to
  // entries that EXIST in ai-tokenizer (deterministic, not `|| null`).
  it('google (canonical alias of gemini) resolves gemini-2.5-flash pricing', () => {
    const cost = estimateCostUsd({
      provider: 'google',
      modelId: 'gemini-2.5-flash',
      inputTokens: 1000,
      outputTokens: 0,
    });
    expect(cost).not.toBeNull();
    expect(cost!).toBeGreaterThan(0);
  });

  it('minimax provider resolves minimax-m2 pricing', () => {
    const cost = estimateCostUsd({
      provider: 'minimax',
      modelId: 'minimax-m2',
      inputTokens: 1000,
      outputTokens: 0,
    });
    expect(cost).not.toBeNull();
    expect(cost!).toBeGreaterThan(0);
  });

  it('unverified served models stay null — never a fabricated price', () => {
    // glm-6.0 has no verified price (neither in ai-tokenizer nor owned) → it is NOT
    // mapped by approximation to glm-5/5.2. Honest "—".
    expect(
      estimateCostUsd({ provider: 'zhipu', modelId: 'glm-6.0', inputTokens: 1000, outputTokens: 500 }),
    ).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// estimateCostUsd — subscription billing gate (TER-666 / A2.4)
// ─────────────────────────────────────────────────────────────────────────────

describe('estimateCostUsd — subscription providers return null (no phantom per-token cost)', () => {
  it('zhipu-coding (GLM Coding Plan) → null even for a model with an owned rate', () => {
    // glm-5.2 IS priced on the zhipu direct path, but zhipu-coding is a flat plan
    // → no per-token cost. Mutation: dropping the gate prices it → number → red.
    expect(
      estimateCostUsd({ provider: 'zhipu-coding', modelId: 'glm-5.2-coding', inputTokens: 1_000_000, outputTokens: 500_000 }),
    ).toBeNull();
  });

  it('anthropic-oauth (Claude Max) → null even though ai-tokenizer has a claude rate', () => {
    expect(
      estimateCostUsd({ provider: 'anthropic-oauth', modelId: 'claude-3-haiku', inputTokens: 1000, outputTokens: 500 }),
    ).toBeNull();
  });

  it('openai-codex-oauth and its codex-oauth alias → null (ChatGPT plan)', () => {
    expect(
      estimateCostUsd({ provider: 'openai-codex-oauth', modelId: 'gpt-4o', inputTokens: 1000, outputTokens: 0 }),
    ).toBeNull();
    expect(
      estimateCostUsd({ provider: 'codex-oauth', modelId: 'gpt-4o', inputTokens: 1000, outputTokens: 0 }),
    ).toBeNull();
  });

  it('explicit billingType overrides the provider default both ways', () => {
    // usage-billed anthropic-oauth (BYOK-like) → priced.
    expect(
      estimateCostUsd({ provider: 'anthropic-oauth', modelId: 'claude-3-haiku', inputTokens: 1000, outputTokens: 0, billingType: 'usage' }),
    ).toBeGreaterThan(0);
    // subscription-billed anthropic (API key on a flat deal) → null.
    expect(
      estimateCostUsd({ provider: 'anthropic', modelId: 'claude-3-haiku', inputTokens: 1000, outputTokens: 0, billingType: 'subscription' }),
    ).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// estimateCostBreakdownUsd — per-component + no reasoning double-charge (A2.1)
// ─────────────────────────────────────────────────────────────────────────────

describe('estimateCostBreakdownUsd', () => {
  const IN = 2.5e-7;
  const OUT = 1.25e-6;
  const CACHE_READ = 3e-8;

  it('splits the cost into components that sum to total', () => {
    const b = estimateCostBreakdownUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 1000,
      outputTokens: 500,
      cachedReadTokens: 2000,
    })!;
    expect(b.input).toBeCloseTo(1000 * IN, 12);
    expect(b.output).toBeCloseTo(500 * OUT, 12);
    expect(b.cacheRead).toBeCloseTo(2000 * CACHE_READ, 12);
    expect(b.total).toBeCloseTo(b.input + b.output + b.cacheRead + b.cacheWrite, 12);
  });

  it('does NOT charge reasoning tokens separately (they are a subset of output)', () => {
    // reasoningTokens is not even an input to the cost — total must match the
    // input+output+cache math with no extra reasoning term. Mutation guard
    // against re-introducing the old double-charge.
    const b = estimateCostBreakdownUsd({
      provider: 'anthropic',
      modelId: 'claude-3-haiku',
      inputTokens: 1000,
      outputTokens: 500,
    })!;
    expect(b.total).toBeCloseTo(1000 * IN + 500 * OUT, 12);
  });

  it('returns null for subscription and unpriced, like estimateCostUsd', () => {
    expect(estimateCostBreakdownUsd({ provider: 'zhipu-coding', modelId: 'glm-5.2-coding', inputTokens: 10, outputTokens: 10 })).toBeNull();
    expect(estimateCostBreakdownUsd({ provider: 'openrouter', modelId: 'x/y', inputTokens: 10, outputTokens: 10 })).toBeNull();
  });
});

describe('catalogPriceOrNull', () => {
  it('[PRICE-AC-1] a missing input or output is unknown, not zero', () => {
    expect(catalogPriceOrNull(undefined)).toBeNull();
    expect(catalogPriceOrNull({ input: 1 })).toBeNull();
    expect(catalogPriceOrNull({ output: 2 })).toBeNull();
    const price = catalogPriceOrNull({ input: 1, output: 2 });
    expect(price).toEqual({ input: 1, output: 2, cacheRead: 1, cacheWrite: 1 });
  });
});

describe('missing price report', () => {
  it('[PRICE-AC-2] an unpriced model is reported once, a subscription is not', () => {
    clearMissingPriceReports();
    const seen: string[] = [];
    setMissingPriceReporter((notice) => {
      seen.push(`${notice.provider}:${notice.modelId}`);
    });
    estimateCostUsd({ provider: 'zhipu-coding', modelId: 'glm-5.2-coding', inputTokens: 10, outputTokens: 10 });
    estimateCostUsd({ provider: 'openrouter', modelId: 'no-such-model', inputTokens: 10, outputTokens: 10 });
    estimateCostUsd({ provider: 'openrouter', modelId: 'no-such-model', inputTokens: 20, outputTokens: 20 });
    expect(seen).toEqual(['openrouter:no-such-model']);
    setMissingPriceReporter(null);
    clearMissingPriceReports();
  });
});
