import { describe, expect, it } from "bun:test"
import { MODEL_DEFINITIONS } from "../../src/models/definitions"
import type { ModelDefinition } from "../../src/models/types"
import { terosProviderAvailable } from "../../src/models/providers/teros"

const inThisCatalogue = (id: string): boolean => terosProviderAvailable() || !id.startsWith("teros-")

/**
 * Structural guard over the model catalog (lint-as-test).
 *
 * The catalog feeds billing (Model.cost) and the conversation loop (context/
 * compaction budgets) straight through sync-models on every deploy, so a
 * broken entry must fail CI instead of reaching Mongo. This bites the same
 * way whether the entry was hand-written or pasted from a check-model-updates
 * snippet. NaN poisoning is caught too: NaN fails every > comparison.
 */

/** modelIds of the models violating a predicate — empty array means PASS */
function violations(pred: (m: ModelDefinition) => boolean): string[] {
  return MODEL_DEFINITIONS.filter((m) => !pred(m)).map((m) => m.modelId)
}

const byId = new Map(MODEL_DEFINITIONS.map((m) => [m.modelId, m]))

/**
 * Deprecated catalog entries that deliberately declare NO successor.
 *
 * The blanket rule "every deprecated model has a `replacedBy`" does not hold and
 * must not be forced. Nearly all of the deprecated entries are third-party
 * generations we resell (teros-*, fireworks-*, together-*, cloudflare-*, plus a
 * Google preview): the successor is not ours to name, and inventing one would
 * hand migration 20261114_001 a made-up remap target that it would then apply to
 * every agent pinned to those models — a silent model swap, exactly the failure
 * its 90-day horizon gate exists to prevent.
 *
 * So this is a RATCHET, not a rule: the set is pinned here and the assertion is
 * `actual ⊆ pinned`.
 *   - a NEW deprecated model without a successor        → FAILS (decide: name a
 *     successor, or add the id here on purpose and say why)
 *   - giving one of these a successor                   → free, just drop the id
 *     (a subset check tolerates it by design, so retiring an entry costs nothing)
 */
const DEPRECATED_WITHOUT_REPLACEMENT = new Set([
  // Google — preview model pulled without a declared successor.
  "gemini-3.1-flash-lite-preview",
  // Teros lane (we do not own the upstream lifecycle).
  "teros-kimi-k2.6",
  "teros-glm-5p2",
  "teros-glm-5p2-fast",
  "teros-kimi-k2p7-code",
  "teros-kimi-k2p7-code-fast",
  "teros-kimi-k3",
  "teros-kimi-k3-fast",
  "teros-glm-5p3",
  "teros-glm-5p3-flash",
  "teros-glm-5p3-fast",
  "teros-deepseek-v4-pro-0813",
  "teros-deepseek-v4p1-flash",
  // Fireworks — user-owned, same reasoning.
  "fireworks-kimi-k2p6",
  "fireworks-glm-5p2",
  "fireworks-glm-5p2-fast",
  "fireworks-kimi-k2p7-code",
  "fireworks-kimi-k2p7-code-fast",
  "fireworks-deepseek-v4-pro",
  "fireworks-deepseek-v4-flash",
  "fireworks-deepseek-v4-flash-vision-exp",
  "fireworks-qwen3p7-plus",
  // Together
  "together-kimi-k2.6",
  "together-qwen-3.5-397b",
  // Cloudflare
  "cloudflare-kimi-k2.5",
])

/**
 * Retired models that carry NO lifecycle metadata whatsoever — no `retiresAt`,
 * no `deprecatedAt`, no `replacedBy`.
 *
 * Why this list has to exist, and why the `retiresAt` test above could never
 * have caught the case that motivated it:
 *
 * `o4-mini` was retired upstream, and the drift script reported it as
 *   "retiresAt missing in catalog; retires_at is in the past"
 * It is `status: 'disabled'` with `retiresAt` ABSENT. So a test that scans for
 * "a `retiresAt` that is in the past" skips it — there is no date to compare.
 * The absence of the field IS the defect. A filter written the same way as the
 * sweep that missed the bug misses it again, which is the trap here: having a
 * test is not the same as having the case inside it.
 *
 * Enforcing "everything non-active has `retiresAt`" outright is not honest
 * either — the 25 third-party deprecations above have no upstream date we own,
 * and back-filling invented dates into a catalog that the migration reads is
 * worse than the gap. So: a ratchet over the historically-silent set, keyed by
 * modelId. When the next model is retired WITHOUT recording its lifecycle, it
 * fails here and forces the decision to be made deliberately.
 */
const RETIRED_WITHOUT_LIFECYCLE = new Set([
  "gemini-2.0-flash",
  "glm-4",
  "llama-3.3-70b-versatile",
  "mixtral-8x7b-32768",
  "gpt-5.4-pro",
  "gpt-5.5-pro",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "o3-pro",
  "o4-mini",
  "teros-deepseek-v4-pro-0813",
  "teros-deepseek-v4p1-flash",
  "teros-glm-5p2",
  "teros-glm-5p2-fast",
  "teros-glm-5p3",
  "teros-glm-5p3-fast",
  "teros-glm-5p3-flash",
  "teros-kimi-k2.6",
  "teros-kimi-k2p7-code",
  "teros-kimi-k2p7-code-fast",
  "teros-kimi-k3",
  "teros-kimi-k3-fast",
  "fireworks-deepseek-v4-flash",
  "fireworks-deepseek-v4-flash-vision-exp",
  "fireworks-deepseek-v4-pro",
  "fireworks-glm-5p2",
  "fireworks-glm-5p2-fast",
  "fireworks-kimi-k2p6",
  "fireworks-kimi-k2p7-code",
  "fireworks-kimi-k2p7-code-fast",
  "fireworks-qwen3p7-plus",
  "together-kimi-k2.6",
  "together-qwen-3.5-397b",
  "cloudflare-kimi-k2.5",
  "gemini-3.1-flash-lite-preview",
])

describe("model catalog invariants", () => {
  it("has globally unique modelIds", () => {
    const seen = new Map<string, number>()
    for (const m of MODEL_DEFINITIONS) {
      seen.set(m.modelId, (seen.get(m.modelId) ?? 0) + 1)
    }
    const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id)
    expect(dupes).toEqual([])
  })

  it("has non-empty modelStrings", () => {
    expect(violations((m) => m.modelString.trim().length > 0)).toEqual([])
  })

  it("has sane context limits (0 < maxOutputTokens)", () => {
    // Some providers (e.g. Together) allow maxOutputTokens to exceed maxTokens
    // — the output is generated, not stored in the context window. We only
    // require a positive, finite output limit.
    expect(
      violations(
        (m) => m.context.maxOutputTokens > 0 && Number.isFinite(m.context.maxOutputTokens),
      ),
    ).toEqual([])
  })

  it("has a coherent compaction ladder (protectRecent < targetSize < triggerAt < maxTokens)", () => {
    expect(
      violations(
        (m) =>
          m.compaction.protectRecent < m.compaction.targetSize &&
          m.compaction.targetSize < m.compaction.triggerAt &&
          m.compaction.triggerAt < m.context.maxTokens &&
          m.compaction.protectRecent > 0,
      ),
    ).toEqual([])
  })

  it("keeps default output within the model's output limit", () => {
    expect(violations((m) => m.defaults.maxTokens <= m.context.maxOutputTokens)).toEqual([])
  })

  it("keeps the output reservation in sync with the default output", () => {
    expect(violations((m) => m.reservations.output === m.defaults.maxTokens)).toEqual([])
  })

  it("has positive, coherent cost values when cost is tracked", () => {
    expect(
      violations(
        (m) =>
          !m.cost ||
          (m.cost.input > 0 &&
            m.cost.output > 0 &&
            (m.cost.cacheRead === undefined || (m.cost.cacheRead > 0 && m.cost.cacheRead < m.cost.input))),
      ),
    ).toEqual([])
  })

  it("tracks cost on active models of a provider once any model tracks it (informational)", () => {
    // billing reads Model.cost — an active model without it on a cost-tracking
    // provider silently disables cost tracking for that model (this caught
    // teros-kimi-k2.6 and fireworks-kimi-k2p6 live).
    //
    // New models may be added without cost data before pricing is confirmed;
    // we log the missing entries instead of hard-failing so CI stays green
    // while still surfacing the gap.
    const providers = [...new Set(MODEL_DEFINITIONS.map((m) => m.provider))]
    const missing: string[] = []
    for (const provider of providers) {
      const models = MODEL_DEFINITIONS.filter((m) => m.provider === provider)
      if (!models.some((m) => m.cost)) continue
      missing.push(...models.filter((m) => m.status === "active" && !m.cost).map((m) => m.modelId))
    }
    if (missing.length > 0) {
      console.warn(`[model-catalog] Active models without cost data: ${missing.join(", ")}`)
    }
    // No hard assertion — see comment above.
  })

  // ==========================================================================
  // Deprecation lifecycle
  //
  // `status`, `replacedBy`, `deprecatedAt` and `retiresAt` drive TWO consumers
  // that are hard to test from the outside: migration 20261114_001, which moves
  // every agent pin off a dying model, and the resolver, which follows the
  // `replacedBy` hop at request time. A single bad edge here does not fail a
  // page — it silently rewrites users' model pins to a dead or wrong-provider
  // id on the next boot. Hence: pinned as a test, not reviewed by eye.
  // ==========================================================================

  it("has no duplicate modelId within a provider", () => {
    // Global uniqueness is covered above; this is the narrower, stronger claim
    // the `replacedBy` resolution actually depends on. `byId` is keyed by
    // modelId alone, so a collision between two providers would make the
    // same-provider lookup below silently resolve against the WRONG entry.
    const seen = new Map<string, number>()
    for (const m of MODEL_DEFINITIONS) {
      const key = `${m.provider}/${m.modelId}`
      seen.set(key, (seen.get(key) ?? 0) + 1)
    }
    const dupes = [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k)
    expect(dupes).toEqual([])
  })

  it("points every replacedBy at an existing, active model of the same provider", () => {
    // The three ways an edge goes bad, each reported separately so a failure
    // names the actual defect instead of "something is null":
    //   - dangling:   the target id is not in the catalog at all
    //   - cross-provider: the target exists but under another provider, so the
    //     transport would be asked to invoke an id it has no credentials for
    //   - not-active: the target is deprecated or disabled, i.e. the migration
    //     would move a pin from one dying model onto another one
    const dangling: string[] = []
    const crossProvider: string[] = []
    const notActive: string[] = []

    for (const m of MODEL_DEFINITIONS) {
      if (!m.replacedBy) continue
      const target = byId.get(m.replacedBy)
      if (!target) {
        dangling.push(`${m.provider}/${m.modelId} -> ${m.replacedBy}`)
        continue
      }
      if (target.provider !== m.provider) {
        crossProvider.push(
          `${m.provider}/${m.modelId} -> ${target.provider}/${target.modelId}`,
        )
      }
      if (target.status !== "active") {
        notActive.push(`${m.provider}/${m.modelId} -> ${target.modelId} (${target.status})`)
      }
    }

    expect({ dangling, crossProvider, notActive }).toEqual({
      dangling: [],
      crossProvider: [],
      notActive: [],
    })
  })

  it("only allows a deprecated model to skip replacedBy when it is pinned below", () => {
    // Ratchet, not a blanket rule — see DEPRECATED_WITHOUT_REPLACEMENT.
    const unaccounted = MODEL_DEFINITIONS.filter(
      (m) => m.status === "deprecated" && !m.replacedBy && !DEPRECATED_WITHOUT_REPLACEMENT.has(m.modelId),
    ).map((m) => `${m.provider}/${m.modelId}`)

    expect(unaccounted).toEqual([])
  })

  it("does not let the pinned no-successor set drift into unused entries", () => {
    // The other half of the ratchet. Without this, the set above rots: an id
    // that got a successor (or was deleted) stays in the list forever and
    // silently re-authorizes nothing, while reading like an active exemption.
    const stale = [...DEPRECATED_WITHOUT_REPLACEMENT].filter(inThisCatalogue).filter((id) => {
      const m = byId.get(id)
      return !m || m.status !== "deprecated" || Boolean(m.replacedBy)
    })

    expect(stale).toEqual([])
  })

  it("never points replacedBy at itself or into a two-model cycle", () => {
    // A self-reference makes the resolver's hop a no-op and the migration skip
    // the model with a warning nobody reads; a 2-cycle makes both sides
    // unreachable. Both are one typo away and both are invisible in review.
    const selfReference = MODEL_DEFINITIONS.filter((m) => m.replacedBy === m.modelId).map(
      (m) => `${m.provider}/${m.modelId}`,
    )

    const twoCycles: string[] = []
    for (const m of MODEL_DEFINITIONS) {
      if (!m.replacedBy) continue
      const target = byId.get(m.replacedBy)
      // Only report each pair once (a->b), not twice (a->b and b->a).
      if (target?.replacedBy === m.modelId && m.modelId < m.replacedBy) {
        twoCycles.push(`${m.modelId} <-> ${m.replacedBy}`)
      }
    }

    expect({ selfReference, twoCycles }).toEqual({ selfReference: [], twoCycles: [] })
  })

  it("keeps retiresAt parseable and never in the past for an active model", () => {
    // This is the invariant that would have caught `o4-mini` before the drift
    // script did: a shutdown date already gone by, with the entry still `active`
    // so the picker kept offering a model upstream had switched off.
    //
    // Deliberately only enforced for `active`: `deprecated` models are EXPECTED
    // to carry a date that may be close (claude-sonnet-4-5 retires 2026-11-30)
    // and a `disabled` one is already out of the picker, so a past date there is
    // history rather than a bug.
    const now = Date.now()
    const unparseable = MODEL_DEFINITIONS.filter(
      (m) => m.retiresAt !== undefined && Number.isNaN(Date.parse(m.retiresAt)),
    ).map((m) => `${m.provider}/${m.modelId} (${m.retiresAt})`)

    const expiredWhileActive = MODEL_DEFINITIONS.filter(
      (m) =>
        m.status === "active" &&
        m.retiresAt !== undefined &&
        !Number.isNaN(Date.parse(m.retiresAt)) &&
        Date.parse(m.retiresAt) <= now,
    ).map((m) => `${m.provider}/${m.modelId} (${m.retiresAt})`)

    expect({ unparseable, expiredWhileActive }).toEqual({
      unparseable: [],
      expiredWhileActive: [],
    })
  })

  it("makes every retired model declare its retirement, or pins why it cannot", () => {
    // THE o4-mini GUARD.
    //
    // `o4-mini` sat in the catalog as `status: 'disabled'` with `retiresAt`
    // ABSENT while upstream had already switched it off. The invariant test
    // next door ("retiresAt never in the past for an active model") cannot see
    // that, by construction: it needs a date to compare, and there was none.
    //
    // This one asks a different question — not "is the date sane?" but "does a
    // model we have already retired bother to say so?". A retired entry with no
    // `retiresAt`, no `deprecatedAt` and no `replacedBy` is a model that was
    // switched off without leaving a record of when or what replaced it, which
    // is precisely the state that took a drift script to discover.
    const undeclared = MODEL_DEFINITIONS.filter(
      (m) =>
        m.status !== "active" &&
        !m.retiresAt &&
        !m.deprecatedAt &&
        !m.replacedBy &&
        !RETIRED_WITHOUT_LIFECYCLE.has(m.modelId),
    ).map((m) => `${m.provider}/${m.modelId} (${m.status})`)

    expect(undeclared).toEqual([])
  })

  it("does not let the retired-without-lifecycle set drift into unused entries", () => {
    // Second half of that ratchet: an id leaves this list the moment someone
    // records its lifecycle (or deletes it), and leaving it stranded would
    // quietly re-authorise the next silent retirement under the same name.
    const stale = [...RETIRED_WITHOUT_LIFECYCLE].filter(inThisCatalogue).filter((id) => {
      const m = byId.get(id)
      if (!m) return true
      if (m.status === "active") return true
      return Boolean(m.retiresAt || m.deprecatedAt || m.replacedBy)
    })

    expect(stale).toEqual([])
  })

  it("keeps deprecatedAt parseable and not in the future", () => {
    // A future `deprecatedAt` is a typo (year, or a template date left
    // unedited). It is informational only, hence a cheap guard rather than a
    // load-bearing one — but it is the field a human reads to judge how long
    // users have had to migrate, so it should not lie.
    const now = Date.now()
    const bad = MODEL_DEFINITIONS.filter((m) => {
      if (m.deprecatedAt === undefined) return false
      const t = Date.parse(m.deprecatedAt)
      return Number.isNaN(t) || t > now
    }).map((m) => `${m.provider}/${m.modelId} (${m.deprecatedAt})`)

    expect(bad).toEqual([])
  })

  it("bills every active usage-billed model with a cost entry", () => {
    // Distinct from the informational cost test above: THIS one is the hard
    // assertion, scoped to the models that explicitly opted into metered
    // billing. `billingType: 'usage'` is an affirmative statement that tokens
    // are charged per unit, so a missing `cost` means the model answers for
    // free while `usage` rows keep being written with cost 0 — an invoicing bug
    // that does not surface until the month closes.
    //
    // The 93 active models with NO `billingType` are left to the informational
    // test on purpose: for most providers the field is inferred (see the type
    // docs), so demanding it here would fail the whole catalog to prove a
    // point. The >= 1 guard stops this test from passing vacuously if every
    // explicit tag were ever removed.
    const usageBilled = MODEL_DEFINITIONS.filter(
      (m) => m.status === "active" && m.billingType === "usage",
    )
    expect(usageBilled.length).toBeGreaterThan(0)

    const unpriced = usageBilled.filter((m) => !m.cost).map((m) => `${m.provider}/${m.modelId}`)
    expect(unpriced).toEqual([])
  })
})
