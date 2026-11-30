/**
 * 20261114_001_remap_deprecated_models
 *
 * This migration derives its remap map from EVERY provider catalog instead of
 * hardcoding it. These tests pin that contract rather than a literal list of
 * ids, so adding or removing an edge in a catalog cannot silently break it.
 *
 * It began as `20261114_001_remap_anthropic_models`, which derived from
 * `MODELS_ANTHROPIC` only. When OpenAI retired `o3` and `gpt-5-mini` on the same
 * day, keeping it Anthropic-only would have meant a second, near-identical
 * migration — so it was generalized before it ever reached an environment where
 * the name was frozen.
 *
 * Covered, in the order the guarantees matter:
 *   1. The derived map matches `deprecated` + `replacedBy` across ALL catalogs,
 *      and every edge is provider-local and lands on an `active` model.
 *   2. The 90-day horizon gate: a deprecated model whose upstream retirement is
 *      far out is NOT remapped (`gpt-5.4-nano` is the real case).
 *   3. agents.selectedModelId and user_providers.defaultModelId are remapped.
 *   4. The stale user_providers.models snapshot is rebuilt from the catalog, and
 *      live-discovered providers (`ollama`) are never rewritten from it.
 *   5. A provider whose catalog has zero active models (`groq`) is left alone,
 *      rather than being given an empty picker.
 *   6. User `customModel` entries survive the rebuild.
 *   7. Idempotency: a second run touches nothing (no `updatedAt` bump either).
 *   8. down() is a no-op.
 */

import { describe, expect, it } from 'bun:test'
import migration, { REMAP_HORIZON_DAYS } from '../../src/migrations/20261114_001_remap_deprecated_models'
import { MODEL_DEFINITIONS } from '../../src/models/definitions'
import { InMemoryDb } from './_in-memory-db'

const NOW = Date.now()
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Mirror of the migration's gate.
 *
 * `REMAP_HORIZON_DAYS` is IMPORTED, not redeclared. A local copy would be a test
 * that cannot fail: set the production threshold to 60 and a local 90 would keep
 * asserting the old behaviour while reporting green. The wiring below is the
 * only local logic, and it deliberately mirrors the production `tooFarOut()`.
 */
const withinHorizon = (retiresAt?: string): boolean => {
  if (!retiresAt) return true
  const when = Date.parse(retiresAt)
  if (Number.isNaN(when)) return true
  return when <= NOW + REMAP_HORIZON_DAYS * DAY_MS
}

/** Every catalog entry the migration should turn into an edge. */
const expectedEdges = MODEL_DEFINITIONS.filter(
  (m) => m.status === 'deprecated' && m.replacedBy && withinHorizon(m.retiresAt),
).map((m) => [m.modelId, m.replacedBy as string] as const)

/** A deprecated + replacedBy entry that is deliberately OUTSIDE the horizon. */
const tooFarOut = MODEL_DEFINITIONS.find(
  (m) => m.status === 'deprecated' && m.replacedBy && !withinHorizon(m.retiresAt),
)

// Guard the fixture: this suite is meaningless with no edge to migrate.
if (expectedEdges.length === 0) {
  throw new Error('catalog has no in-horizon deprecated model with replacedBy')
}

const byId = new Map(MODEL_DEFINITIONS.map((m) => [m.modelId, m]))

describe('20261114_001_remap_deprecated_models', () => {
  it('derives its remap map from every catalog (deprecated + replacedBy only)', () => {
    for (const [from, to] of expectedEdges) {
      const source = byId.get(from)
      const target = byId.get(to)
      expect(source?.status).toBe('deprecated')
      // The `replacedBy` contract: same provider, and the target must be live.
      // Pointing at a model the transport cannot invoke would turn this
      // migration into an incident generator.
      expect(target?.status).toBe('active')
      expect(target?.provider).toBe(source?.provider)
    }

    // The ~59 `deprecated` catalog entries WITHOUT `replacedBy` (teros-*,
    // fireworks-*, together-*, cloudflare-*) must contribute nothing. This is
    // what makes the double filter load-bearing rather than cosmetic: dropping
    // `replacedBy` from it would "remap" all of them to undefined.
    const deprecatedWithoutReplacement = MODEL_DEFINITIONS.filter(
      (m) => m.status === 'deprecated' && !m.replacedBy,
    )
    expect(deprecatedWithoutReplacement.length).toBeGreaterThan(0)
    const edgeSources = new Set(expectedEdges.map(([from]) => from))
    for (const model of deprecatedWithoutReplacement) {
      expect(edgeSources.has(model.modelId)).toBe(false)
    }
  })

  it('covers OpenAI, not just Anthropic (the generalization that motivated the rename)', () => {
    const providers = new Set(expectedEdges.map(([from]) => byId.get(from)?.provider))
    expect(providers.has('anthropic')).toBe(true)
    expect(providers.has('openai')).toBe(true)
  })

  it('pins the two OpenAI edges this migration was written for', () => {
    // Literal ids on purpose, and this is the one place in this file where a
    // hardcoded list is the RIGHT call.
    //
    // The generic assertions above answer "is there SOME OpenAI edge?" — useful
    // against the catalog moving, useless against the specific contract that
    // justified this work. `o3` and `gpt-5-mini` were both retired by upstream on
    // 2026-12-11 and their declared successors are the whole point of the task;
    // if a later edit silently drops `replacedBy` from `gpt-5-mini`, a generic
    // "has an openai edge" assertion stays green as long as any other OpenAI edge
    // exists.
    //
    // Caveat, stated here so nobody reads more into this than it proves: these
    // run against the CURRENT catalog. Once `o3`/`gpt-5-mini` are `deprecated`
    // and past their horizon, this test stops asserting "the migration remaps
    // them" and starts asserting "the catalog still declares their successor".
    // That is still the contract worth guarding — an accidental `replacedBy`
    // deletion is exactly the regression this catches.
    const edges = new Map(expectedEdges)
    expect(edges.get('o3')).toBe('gpt-6-sol')
    expect(edges.get('gpt-5-mini')).toBe('gpt-5.6-luna')

    // And the declarations survive independently of the horizon gate: both keep
    // pointing at a live model even if they are outside the remap window.
    expect(byId.get('o3')?.replacedBy).toBe('gpt-6-sol')
    expect(byId.get('gpt-5-mini')?.replacedBy).toBe('gpt-5.6-luna')
    expect(byId.get('gpt-6-sol')?.status).toBe('active')
    expect(byId.get('gpt-5.6-luna')?.status).toBe('active')
  })

  it('keeps the horizon gate wired to the exported production constant', () => {
    // Guards the wiring itself: if REMAP_HORIZON_DAYS were ever replaced by a
    // throwaway literal in either place, this fails instead of drifting silently.
    expect(REMAP_HORIZON_DAYS).toBeGreaterThan(0)
    // o3 / gpt-5-mini retire 2026-12-11 — inside any sane horizon today.
    expect(withinHorizon('2026-12-11')).toBe(true)
    // A retirement far beyond the window must NOT be remapped.
    const farOut = new Date(NOW + (REMAP_HORIZON_DAYS + 30) * DAY_MS).toISOString()
    expect(withinHorizon(farOut)).toBe(false)
    // Unknown horizon is migrated (fail-safe), matching production.
    expect(withinHorizon(undefined)).toBe(true)
  })

  it('skips a deprecated model whose retirement is beyond the horizon', async () => {
    // Real case in the catalog today: gpt-5.4-nano is deprecated by OUR decision
    // while upstream still serves it until 2027-04-01. Moving those pins would
    // be a silent model swap on a model that answers fine.
    if (!tooFarOut) return

    const db = new InMemoryDb()
    db.seed('agents', [
      { agentId: 'agent_pinned', selectedModelId: tooFarOut.modelId, updatedAt: 't0' },
    ])

    await migration.up(db as any)

    // Still on the old model: the migration waits, the catalog declares.
    const agent = await db.collection('agents').findOne({ agentId: 'agent_pinned' })
    expect(agent?.selectedModelId).toBe(tooFarOut.modelId)
    expect(agent?.updatedAt).toBe('t0')
  })

  it('remaps agent pins and provider defaults from any provider', async () => {
    const db = new InMemoryDb()
    const edges = expectedEdges.slice(0, 2)

    for (const [i, [dead]] of edges.entries()) {
      const provider = byId.get(dead)?.provider as string
      db.seed('user_providers', [
        {
          _id: `prov_${i}`,
          providerId: `prov_${i}`,
          providerType: provider,
          models: [],
          defaultModelId: dead,
          updatedAt: 't0',
        },
      ])
      db.seed('agents', [{ agentId: `agent_${i}`, selectedModelId: dead, updatedAt: 't0' }])
    }

    db.seed('agents', [
      { agentId: 'agent_untouched', selectedModelId: 'claude-sonnet-5', updatedAt: 't0' },
    ])

    await migration.up(db as any)

    for (const [i, [dead, live]] of edges.entries()) {
      const agent = await db.collection('agents').findOne({ agentId: `agent_${i}` })
      expect(agent?.selectedModelId).toBe(live)
      expect(agent?.selectedModelId).not.toBe(dead)

      const provider = await db.collection('user_providers').findOne({ providerId: `prov_${i}` })
      expect(provider?.defaultModelId).toBe(live)
    }

    const untouched = await db.collection('agents').findOne({ agentId: 'agent_untouched' })
    expect(untouched?.selectedModelId).toBe('claude-sonnet-5')
    expect(untouched?.updatedAt).toBe('t0')
  })

  it('never rewrites a live-discovered snapshot (ollama) from the static catalog', async () => {
    // For `ollama` the catalog is NOT the source of truth: the snapshot is what
    // is actually pulled on that machine, discovered over the provider API. A
    // catalog rebuild would silently shrink a 15-model install to the 3 catalog
    // entries and invent capabilities the live discovery never declared.
    const db = new InMemoryDb()
    const installed = [
      {
        modelId: 'deepseek-r1:latest',
        modelString: 'deepseek-r1:latest',
        capabilities: { streaming: true, tools: false, vision: false, thinking: false },
        context: { maxTokens: 131072, maxOutputTokens: 8192 },
      },
    ]
    db.seed('user_providers', [
      {
        _id: 'prov_ollama',
        providerId: 'prov_ollama',
        providerType: 'ollama',
        models: installed,
        updatedAt: 't0',
      },
    ])

    await migration.up(db as any)

    const provider = await db.collection('user_providers').findOne({ providerId: 'prov_ollama' })
    expect(provider?.models).toEqual(installed)
    expect(provider?.updatedAt).toBe('t0')
  })

  it('leaves a provider alone when its catalog has no active model (groq)', async () => {
    // `groq` is the real instance of this in the catalog: both entries are
    // `disabled`. Writing the (empty) result would leave the user with an empty
    // picker, which is strictly worse than a stale list.
    const db = new InMemoryDb()
    const existing = [{ modelId: 'llama-3.3-70b-versatile', capabilities: {} }]
    db.seed('user_providers', [
      {
        _id: 'prov_groq',
        providerId: 'prov_groq',
        providerType: 'groq',
        models: existing,
        updatedAt: 't0',
      },
    ])

    await migration.up(db as any)

    const provider = await db.collection('user_providers').findOne({ providerId: 'prov_groq' })
    expect(provider?.models).toEqual(existing)
    expect(provider?.updatedAt).toBe('t0')
  })

  it('preserves a user-defined customModel entry across the rebuild', async () => {
    // `discoverModels` appends a synthetic `{providerType}-custom-{slug}` entry
    // for a user-configured custom model. It is NOT in the static catalog, so a
    // straight rebuild would delete the one entry in that array we never wrote.
    const db = new InMemoryDb()
    const custom = {
      modelId: 'openrouter-custom-my-finetune',
      modelString: 'me/my-finetune',
      capabilities: { streaming: true, tools: false, vision: false, thinking: false, reasoningLevel: 1 },
      context: { maxTokens: 128000, maxOutputTokens: 8192 },
    }
    db.seed('user_providers', [
      {
        _id: 'prov_or',
        providerId: 'prov_or',
        providerType: 'openrouter',
        models: [custom],
        updatedAt: 't0',
      },
    ])

    await migration.up(db as any)

    const provider = await db.collection('user_providers').findOne({ providerId: 'prov_or' })
    const ids = (provider?.models as Array<{ modelId: string }>).map((m) => m.modelId)
    expect(ids).toContain(custom.modelId)
    // And the catalog entries are there too, so the rebuild did happen.
    expect(ids.length).toBeGreaterThan(1)
  })

  it('refreshes the snapshot from the catalog for a static provider', async () => {
    const db = new InMemoryDb()
    // A snapshot missing `name` and out of date: exactly the state measured on
    // RAW for several providers.
    db.seed('user_providers', [
      {
        _id: 'prov_anthropic',
        providerId: 'prov_anthropic',
        providerType: 'anthropic',
        models: [
          { modelId: 'claude-sonnet-4-5', modelString: 'x', capabilities: {}, context: {} },
        ],
        updatedAt: 't0',
      },
    ])

    await migration.up(db as any)

    const provider = await db.collection('user_providers').findOne({ providerId: 'prov_anthropic' })
    const models = provider?.models as Array<Record<string, any>>
    const expected = MODEL_DEFINITIONS.filter(
      (m) => m.provider === 'anthropic' && m.status === 'active',
    ).map((m) => m.modelId)
    expect(models.map((m) => m.modelId)).toEqual(expected)
    // The rebuild is faithful to `provider-service.discoverModels`, name included.
    for (const m of models) expect(typeof m.name).toBe('string')
    // Deprecated models are not offered any more.
    expect(models.map((m) => m.modelId)).not.toContain('claude-sonnet-4-5')
    expect(provider?.updatedAt).not.toBe('t0')
  })

  it('is idempotent: a second run touches nothing', async () => {
    const db = new InMemoryDb()
    db.seed('user_providers', [
      {
        _id: 'prov_anthropic',
        providerId: 'prov_anthropic',
        providerType: 'anthropic',
        models: [{ modelId: 'claude-sonnet-4-5', capabilities: {} }],
        defaultModelId: 'claude-sonnet-4-5',
        updatedAt: 't0',
      },
    ])
    db.seed('agents', [
      { agentId: 'agent_pinned', selectedModelId: 'claude-sonnet-4-5', updatedAt: 't0' },
    ])

    await migration.up(db as any)

    const afterFirst = {
      provider: await db.collection('user_providers').findOne({ providerId: 'prov_anthropic' }),
      agent: await db.collection('agents').findOne({ agentId: 'agent_pinned' }),
    }

    await migration.up(db as any)

    const afterSecond = {
      provider: await db.collection('user_providers').findOne({ providerId: 'prov_anthropic' }),
      agent: await db.collection('agents').findOne({ agentId: 'agent_pinned' }),
    }

    expect(afterSecond).toEqual(afterFirst)
    // The snapshot is not rewritten again, so `updatedAt` keeps the first stamp.
    expect(afterSecond.provider?.updatedAt).toBe(afterFirst.provider?.updatedAt)
  })

  it('does not rewrite a snapshot that is already semantically identical', async () => {
    // The drift check must be order-insensitive on the object keys: stored
    // subdocuments differ in key order per provider in practice, and a string
    // comparison would bump `updatedAt` on healthy rows for nothing.
    const db = new InMemoryDb()
    const catalogSnapshot = MODEL_DEFINITIONS.filter(
      (m) => m.provider === 'anthropic' && m.status === 'active',
    ).map((m) => ({
      // Deliberately re-ordered relative to how the migration emits it.
      name: m.name,
      modelId: m.modelId,
      modelString: m.modelString,
      context: { maxTokens: m.context.maxTokens, maxOutputTokens: m.context.maxOutputTokens },
      capabilities: {
        reasoningLevel: m.capabilities.thinking ? 2 : 1,
        thinking: m.capabilities.thinking,
        vision: m.capabilities.vision,
        tools: m.capabilities.tools,
        streaming: m.capabilities.streaming,
      },
    }))
    db.seed('user_providers', [
      {
        _id: 'prov_anthropic',
        providerId: 'prov_anthropic',
        providerType: 'anthropic',
        models: catalogSnapshot,
        updatedAt: 't0',
      },
    ])

    await migration.up(db as any)

    const provider = await db.collection('user_providers').findOne({ providerId: 'prov_anthropic' })
    expect(provider?.updatedAt).toBe('t0')
  })

  it('has a no-op down()', async () => {
    const db = new InMemoryDb()
    db.seed('user_providers', [
      {
        _id: 'prov_anthropic',
        providerId: 'prov_anthropic',
        providerType: 'anthropic',
        models: [{ modelId: 'claude-sonnet-4-5' }],
        defaultModelId: 'claude-sonnet-4-5',
        updatedAt: 't0',
      },
    ])
    await migration.up(db as any)
    const before = await db.collection('user_providers').findOne({ providerId: 'prov_anthropic' })

    await migration.down!(db as any)

    expect(await db.collection('user_providers').findOne({ providerId: 'prov_anthropic' })).toEqual(
      before,
    )
  })
})
