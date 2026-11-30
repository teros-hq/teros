import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Remap deprecated models — and refresh stale model snapshots — deriving both
 * the remap map and the snapshot from the catalog instead of hardcoding them.
 *
 * This is the declarative follow-up to `20260926_001_remap_deprecated_
 * fireworks_models`, which did the same job for Fireworks with a `REMAP` table
 * written by hand. That table went stale the moment the catalog changed, and
 * the next deprecation would have required writing another migration by hand.
 *
 * It started life as `20261114_001_remap_anthropic_models` (Anthropic only) and
 * was generalized the day the OpenAI deprecations landed: deriving from ONE
 * catalog meant every provider needed its own copy of the same 200 lines. Now
 * the map is built from `MODEL_DEFINITIONS` — the single source of truth — so
 * when any provider retires a generation, flipping `status` in its catalog file
 * is the only edit needed. No code change, no new table, no second migration.
 *
 * Three DB surfaces still point at a model string, and all three matter:
 *
 *   1. `user_providers.models` — a snapshot written when the provider was
 *      created/tested. The resolver (`resolveModelFromProviders`) picks
 *      `selectedModelId` from THIS snapshot, so an agent pinned to a dead model
 *      keeps failing even though the catalog is fixed.
 *   2. `user_providers.defaultModelId` — the fallback used when an agent has no
 *      explicit selection.
 *   3. `agents.selectedModelId` — explicit per-agent pin.
 *
 * ## Why the horizon gate exists
 *
 * A model is remapped only when it is `deprecated`, carries `replacedBy`, AND is
 * about to retire (see `REMAP_HORIZON_DAYS`). The third condition is not
 * decoration — it is the difference between fixing an incident and causing one.
 *
 * `gpt-5.4-nano`, for instance, is `deprecated` in our catalog by OUR decision
 * while upstream still serves it and does not shut it down until 2027-04-01.
 * Without the gate, landing this migration would silently move every agent
 * pinned to it onto `gpt-5.6-luna` — a model swap nobody asked for, on a model
 * that answers fine today. Moving a working pin early is a silent
 * upgrade/downgrade decision that belongs to the user, not to a boot-time
 * migration.
 *
 * The gate does NOT delete the edge: `gpt-5.4-nano` keeps its `replacedBy` as a
 * declaration of intent. It is the migration that waits, not the catalog.
 *
 * ## This is a ONE-SHOT, not a watchdog
 *
 * The runner records executed migrations in `_migrations` and never runs them
 * again (`pendingMigrations` filters by name). So the horizon is evaluated
 * exactly once, on the first boot after this file ships. A model that is
 * outside the window today is NOT picked up later by this same migration — it
 * needs a new migration or a recurring reconciliation job when its date gets
 * close. The 90-day window is therefore chosen wide enough that a quarterly
 * release cadence cannot miss a retirement, not as a scheduling mechanism.
 *
 * ## Fail-safe on an unknown horizon
 *
 * If a deprecated model carries `replacedBy` but has NO `retiresAt`, it IS
 * remapped (and the choice is logged). We already decided it is legacy and we
 * already named its successor; leaving a pin on it risks the harder failure of
 * a chat that breaks with a provider 404 on a date nobody wrote down.
 *
 * ## Validation
 *
 * Targets are validated against the catalog before use: a `replacedBy` that
 * does not exist, lives under a different provider, or is not `active` is
 * skipped with a warning (a bad edge must not poison every pinned agent).
 * Chains are resolved to their terminal active model, so a two-hop deprecation
 * still lands somewhere live in one run.
 *
 * ## Idempotency
 *
 * By construction: after the first run no document holds a dead modelId, so
 * every `updateMany` matches 0, and the snapshot refresh only writes providers
 * whose stored snapshot actually differs from the catalog.
 */

/**
 * Providers whose `models` snapshot is discovered live from the provider's own
 * API (`provider-service.discoverModels`), not built from the static catalog.
 * Rewriting their snapshot from the catalog would replace a real inventory of
 * installed models with a list of models that may not even be pulled locally.
 */
const LIVE_DISCOVERED_PROVIDER_TYPES = ['ollama', 'openai-compatible'] as const

/**
 * How close a retirement has to be before we move pins onto `replacedBy`.
 *
 * Wide on purpose: this migration runs ONCE (see the header), so the window has
 * to cover a plausible release cycle — otherwise a model retiring in six weeks
 * would be skipped by the only run that will ever evaluate it. 90 days is the
 * point where "this model is going away" stops being trivia and starts being
 * scheduling.
 *
 * Exported on purpose: the unit test imports THIS constant instead of keeping
 * its own copy. A duplicated threshold is a test that cannot fail — changing the
 * production value to 60 would leave a local 90 in the test asserting the old
 * behaviour and reporting green for a gate that no longer exists. That is the
 * same failure mode as auditing a function with the function itself, one level
 * removed, and it is cheap to close.
 */
export const REMAP_HORIZON_DAYS = 90

/** Safety net against a self-referencing / cyclic `replacedBy` chain. */
const MAX_REPLACEMENT_HOPS = 8

const DAY_MS = 24 * 60 * 60 * 1000

const migration: Migration = {
  description:
    'Remap deprecated models (derived from every catalog replacedBy) in ' +
    'agents.selectedModelId and user_providers.defaultModelId, and refresh the ' +
    'stale user_providers.models snapshot.',

  async up(db: Db): Promise<void> {
    const userProviders = db.collection('user_providers')
    const agents = db.collection('agents')
    const now = new Date().toISOString()

    const { MODEL_DEFINITIONS } = await import('../models/definitions.js')

    // ── 1. Derive the remap map from every catalog ──────────────────────────
    // Every edge must start at a deprecated model and end at a model that is
    // present, `active`, and under the SAME provider — per the contract
    // documented on `Model.replacedBy` (drop-in migration, same credentials,
    // same billing path).
    const byId = new Map(MODEL_DEFINITIONS.map((m) => [m.modelId, m]))

    const resolveLiveTarget = (from: string): string | null => {
      let current = from
      const seen = new Set<string>([from])
      for (let hop = 0; hop < MAX_REPLACEMENT_HOPS; hop++) {
        const def = byId.get(current)
        if (!def) {
          console.warn(
            `[Migration] skipped ${from}: rejection chain points at unknown model "${current}"`,
          )
          return null
        }
        if (def.status === 'active') {
          // Same-provider is part of the `replacedBy` contract: a cross-provider
          // target is invalid by definition, so refuse it rather than write an
          // id that would never resolve against the provider we hold creds for.
          if (def.provider !== byId.get(from)?.provider) {
            console.warn(
              `[Migration] skipped ${from}: replacedBy target "${current}" is a ${def.provider} ` +
                `model, not a ${byId.get(from)?.provider} one`,
            )
            return null
          }
          return def.modelId
        }
        if (!def.replacedBy) return null
        if (seen.has(def.replacedBy)) {
          console.warn(`[Migration] skipped ${from}: cyclic replacedBy chain at "${def.replacedBy}"`)
          return null
        }
        seen.add(def.replacedBy)
        current = def.replacedBy
      }
      console.warn(`[Migration] skipped ${from}: replacedBy chain longer than ${MAX_REPLACEMENT_HOPS}`)
      return null
    }

    const horizonMs = Date.now() + REMAP_HORIZON_DAYS * DAY_MS

    /**
     * Is this retirement close enough to justify moving pins today?
     * Returns the reason when it is NOT, so the log states why a skipped edge
     * was skipped instead of leaving a future reader to guess.
     */
    const tooFarOut = (retiresAt: string | undefined): string | null => {
      // Unknown horizon: we already decided it is legacy and named a successor,
      // so migrate. Silence here would be the worst of both worlds.
      if (!retiresAt) return null
      const when = Date.parse(retiresAt)
      if (Number.isNaN(when)) {
        console.warn(`[Migration] unparseable retiresAt "${retiresAt}"; treating the horizon as unknown`)
        return null
      }
      if (when <= horizonMs) return null
      const days = Math.round((when - Date.now()) / DAY_MS)
      return `retires in ${days} day(s), beyond the ${REMAP_HORIZON_DAYS}-day window`
    }

    const REMAP: Record<string, string> = {}
    const skipped: string[] = []
    for (const model of MODEL_DEFINITIONS) {
      // Both conditions are load-bearing. 59 catalog entries are `deprecated`
      // with no `replacedBy` at all (the teros-*, fireworks-* and together-*
      // generations): without the second test they would all be "remapped" to
      // undefined in one sweep.
      if (model.status !== 'deprecated' || !model.replacedBy) continue
      const reason = tooFarOut(model.retiresAt)
      if (reason) {
        skipped.push(`${model.modelId} (${reason})`)
        continue
      }
      const target = resolveLiveTarget(model.modelId)
      if (target && target !== model.modelId) REMAP[model.modelId] = target
    }

    const edges = Object.entries(REMAP)
    console.log(
      `[Migration] Derived ${edges.length} remap edge(s) from MODEL_DEFINITIONS: ` +
        (edges.length > 0 ? edges.map(([from, to]) => `${from} → ${to}`).join(', ') : '(none)'),
    )
    if (skipped.length > 0) {
      console.log(
        `[Migration] ${skipped.length} deprecated model(s) deliberately NOT remapped: ` +
          skipped.join(', '),
      )
    }

    // ── 2. Refresh the models snapshot of every static-catalog provider ─────
    // Rebuilt exactly the way `provider-service.discoverModels` builds it —
    // including `name`, which the previous Anthropic-only version omitted. That
    // omission mattered: a snapshot the migration writes without `name` differs
    // from the one a plain provider re-test writes with it, so the next re-test
    // would rewrite it again and the two producers would keep fighting.
    // Written per document and only when it actually differs, so a second run
    // is a strict no-op (a blanket `$set` including `updatedAt` would touch
    // every provider again).
    const snapshotFor = (providerType: string) => {
      if ((LIVE_DISCOVERED_PROVIDER_TYPES as readonly string[]).includes(providerType)) return null
      const defs = MODEL_DEFINITIONS.filter(
        (m) => m.provider === providerType && m.status === 'active',
      )
      if (defs.length === 0) return null
      return defs.map((m) => ({
        modelId: m.modelId,
        name: m.name,
        modelString: m.modelString,
        capabilities: {
          streaming: m.capabilities.streaming,
          tools: m.capabilities.tools,
          vision: m.capabilities.vision,
          thinking: m.capabilities.thinking,
          reasoningLevel: m.capabilities.thinking ? 2 : 1,
        },
        context: { maxTokens: m.context.maxTokens, maxOutputTokens: m.context.maxOutputTokens },
      }))
    }

    /**
     * Are these two snapshots the same inventory?
     *
     * Deliberately NOT `JSON.stringify(a) === JSON.stringify(b)`. Key order in a
     * stored subdocument is whatever the writer happened to emit, and it differs
     * per provider in practice (`teros` rows are `modelId`-first, `google` rows
     * are `name`-first). A string comparison therefore reports reshuffled-but-
     * identical arrays as drift and rewrites them, which breaks the "second run
     * touches nothing" property for no benefit.
     *
     * This is not a theoretical objection. Measured on RAW 2026-11-15, emitting
     * the rebuild with `name` FIRST (a natural choice) made the string check
     * declare all 19 `teros` providers drifted; they are in fact a perfect
     * match. That would have been 19 pointless writes carrying `updatedAt`
     * bumps, from a migration whose whole contract is "no-op on healthy data".
     */
    const sameSnapshot = (stored: unknown, want: readonly unknown[]): boolean => {
      if (!Array.isArray(stored)) return false
      if (stored.length !== want.length) return false
      for (let i = 0; i < want.length; i++) {
        const a = stored[i] as Record<string, any>
        const b = want[i] as Record<string, any>
        if (!a || !b) return false
        // Order of the ARRAY itself is meaningful: it is the picker order, and
        // `provider-service` builds it from the catalog's own order. So compare
        // position by position (index i of one against index i of the other).
        if (a.modelId !== b.modelId) return false
        if (a.name !== b.name) return false
        if (a.modelString !== b.modelString) return false
        if ((a.context?.maxTokens ?? null) !== (b.context?.maxTokens ?? null)) return false
        if ((a.context?.maxOutputTokens ?? null) !== (b.context?.maxOutputTokens ?? null)) return false
        for (const cap of ['streaming', 'tools', 'vision', 'thinking', 'reasoningLevel']) {
          if ((a.capabilities?.[cap] ?? null) !== (b.capabilities?.[cap] ?? null)) return false
        }
      }
      return true
    }

    const providerTypes = await userProviders.distinct('providerType')
    let totalRefreshed = 0

    for (const providerType of providerTypes as string[]) {
      if ((LIVE_DISCOVERED_PROVIDER_TYPES as readonly string[]).includes(providerType)) {
        console.log(`[Migration] ${providerType}: live-discovered snapshot — left untouched`)
        continue
      }
      const snapshot = snapshotFor(providerType)
      // Never write an empty array: that leaves the user with no selectable
      // model at all, which is worse than a stale list. `groq` is the real case
      // today — its catalog has two entries and both are `disabled` — so this
      // guard is not hypothetical, it is the behaviour for a provider that
      // exists in the catalog. If a catalog genuinely has zero active models
      // the snapshot is left alone and the catalog is what needs fixing.
      if (!snapshot) {
        console.warn(
          `[Migration] ${providerType}: no active model in the catalog — leaving the snapshot untouched`,
        )
        continue
      }

      const providers = await userProviders
        .find({ providerType }, { projection: { providerId: 1, models: 1 } })
        .toArray()

      let refreshed = 0
      for (const provider of providers) {
        const doc = provider as { providerId?: string; models?: unknown }
        // Key on `providerId` (the domain id, always present) and keep
        // `providerType` in the filter so a bad providerId can never rewrite a
        // provider of another type. A doc without providerId is malformed —
        // skip it loudly rather than guessing an identity.
        if (typeof doc.providerId !== 'string') {
          console.warn('[Migration] skipped a provider without providerId: cannot key the snapshot update')
          continue
        }

        // Preserve the entries `discoverModels` synthesises from the user's own
        // `config.customModel` (only openrouter / ollama-cloud / ollama do this).
        // They are NOT in the static catalog, so a straight rebuild would delete
        // the user's own custom model from their picker — the one thing in that
        // array we did not invent and must not discard. Measured on RAW
        // 2026-11-15: zero such entries exist there, so this branch is inert
        // today; it exists because the cost of being wrong is a user's custom
        // model disappearing, and the cost of the guard is four lines.
        const stored = Array.isArray(doc.models) ? (doc.models as Array<Record<string, any>>) : []
        const customPrefix = `${providerType}-custom-`
        const preserved = stored.filter(
          (m) => typeof m?.modelId === 'string' && m.modelId.startsWith(customPrefix),
        )
        const wanted = preserved.length > 0 ? [...snapshot, ...preserved] : snapshot

        // Only rewrite providers whose snapshot actually drifted — otherwise a
        // second run would bump `updatedAt` on every provider and stop being a
        // no-op.
        if (sameSnapshot(doc.models, wanted)) continue

        await userProviders.updateOne(
          { providerId: doc.providerId, providerType },
          { $set: { models: wanted, updatedAt: now } },
        )
        refreshed++
      }
      totalRefreshed += refreshed
      console.log(
        `[Migration] ${providerType}: refreshed models snapshot on ${refreshed} of ` +
          `${providers.length} provider(s)`,
      )
    }
    console.log(`[Migration] snapshot refresh total: ${totalRefreshed} provider(s) written`)

    // ── 3. Remap dead defaultModelId / selectedModelId ──────────────────────
    let totalProviders = 0
    let totalAgents = 0
    for (const [deadId, liveId] of edges) {
      // Count first, then write: the blast radius is reported before it is
      // applied, so an unexpectedly large number shows up in the log next to
      // the write instead of being reconstructed afterwards.
      const providersToTouch = await userProviders.countDocuments({ defaultModelId: deadId })
      const agentsToTouch = await agents.countDocuments({ selectedModelId: deadId })
      console.log(
        `[Migration] ${deadId} → ${liveId}: will touch ${providersToTouch} provider default(s) ` +
          `and ${agentsToTouch} agent pin(s)`,
      )

      const p = await userProviders.updateMany(
        { defaultModelId: deadId },
        { $set: { defaultModelId: liveId, updatedAt: now } },
      )
      const a = await agents.updateMany(
        { selectedModelId: deadId },
        { $set: { selectedModelId: liveId, updatedAt: now } },
      )
      totalProviders += p.modifiedCount
      totalAgents += a.modifiedCount
      console.log(
        `[Migration] user_providers.defaultModelId ${deadId} → ${liveId}: ` +
          `${p.modifiedCount} document(s)`,
      )
      console.log(
        `[Migration] agents.selectedModelId ${deadId} → ${liveId}: ${a.modifiedCount} document(s)`,
      )
    }

    console.log(
      `[Migration] remap total: ${totalProviders} provider default(s) and ` +
        `${totalAgents} agent pin(s) moved across ${edges.length} edge(s)`,
    )
    if (edges.length === 0) {
      console.log('[Migration] Nothing to remap: no catalog model is deprecated with a near-term replacedBy')
    }
  },

  async down(db: Db): Promise<void> {
    // No-op by design. Same conclusion as 20260926_001, but a DIFFERENT reason,
    // and the distinction matters to whoever reads this in March:
    //
    //   - In Fireworks, rolling back was IMPOSSIBLE: the models were already
    //     gone upstream, so the old ids 404'd and there was nowhere to go back to.
    //   - Here, rolling back is POSSIBLE and still WRONG. `claude-sonnet-4-5`
    //     answers 200 today (it retires 2026-11-30), so a `down()` would happily
    //     write those ids back into every agent and provider — and then, on
    //     2026-11-30, recreate exactly the incident this migration fixes. It is
    //     not "we cannot revert"; it is "we must not", because the target of the
    //     revert is a model upstream has already scheduled for removal.
    //
    // The snapshot is a second, independent reason: it is a cache of a catalog
    // that has moved on, we never stored the pre-migration array, and "restoring"
    // it would mean writing the dead entries back into the user's model picker.
    //
    // The forward direction is therefore one-way. If a remap target ever proves
    // wrong, the fix is a NEW forward migration with a corrected `replacedBy` in
    // the catalog — which is the whole point of deriving the map instead of
    // hardcoding it: one edit to the catalog beats a bespoke migration.
    void db
    console.log(
      '[Migration] 20261114_001: no-op down (remap targets are live models; rolling ' +
        'back would re-pin agents to retired ones)',
    )
  },
}

export default migration
