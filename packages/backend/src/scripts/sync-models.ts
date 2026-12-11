/**
 * Sync Models Script
 *
 * Syncs LLM model definitions with the models collection in MongoDB.
 * Model definitions are centralized in src/models/definitions.ts
 *
 * Usage:
 *   bun run src/scripts/sync-models.ts [--dry-run]
 *
 * Options:
 *   --dry-run    Show what would be synced without making changes
 */

import { MongoClient } from "mongodb"
import { dirname, join } from "path"
import { fileURLToPath } from "url"
import { isCloudEdition } from "@teros/shared"
import "../config"
import { resolveMongoTarget } from "../db/mongo-target"
import { MODEL_DEFINITIONS } from "../models/definitions"
import { secrets } from "../secrets/secrets-manager"

const __filename_local = fileURLToPath(import.meta.url)
const __dirname_local = dirname(__filename_local)

import type { Model } from "../types/database"

// ============================================================================
// DIFF LOGIC
// ============================================================================

/**
 * Catalog fields that describe a model's LIFE AFTER retirement.
 *
 * They are split out from the rest of the diff for one reason: they are the
 * fields whose absence is indistinguishable from their default. `undefined`
 * means "this model still has a future", and that is an assertion we have to
 * write down, not one we can infer from silence.
 */
const DEPRECATION_FIELDS = ["replacedBy", "deprecatedAt", "retiresAt"] as const

/**
 * Does the stored document need rewriting to match the catalog?
 *
 * Every field that reaches Mongo has to be listed here. Anything missing is a
 * field whose catalog edit never lands — and, worse, one that lands *by
 * accident* whenever some OTHER field of the same row happens to differ, because
 * the update writes the whole document. That is exactly how `replacedBy` behaved
 * before this check existed: measured on RAW 2026-11-15, the catalog declared 11
 * `replacedBy` edges and Mongo held 4, the survivors being the rows that some
 * unrelated edit had already forced to rewrite.
 *
 * Exported so the behaviour can be pinned by a test. The bug above was silent
 * for as long as it was, precisely because nothing could assert on it without a
 * live database.
 */
export function needsModelUpdate(existing: Model, model: Model): boolean {
  return (
    existing.name !== model.name ||
    existing.description !== model.description ||
    existing.provider !== model.provider ||
    existing.modelString !== model.modelString ||
    JSON.stringify(existing.capabilities) !== JSON.stringify(model.capabilities) ||
    JSON.stringify(existing.context) !== JSON.stringify(model.context) ||
    JSON.stringify(existing.defaults) !== JSON.stringify(model.defaults) ||
    JSON.stringify(existing.reservations) !== JSON.stringify(model.reservations) ||
    JSON.stringify(existing.compaction) !== JSON.stringify(model.compaction) ||
    JSON.stringify(existing.providerConfig) !== JSON.stringify(model.providerConfig) ||
    JSON.stringify(existing.cost) !== JSON.stringify(model.cost) ||
    existing.billingType !== model.billingType ||
    existing.status !== model.status ||
    // Kept as its own clause rather than folded into the chain above so a
    // failure here is recognisable in review as "the deprecation lifecycle".
    DEPRECATION_FIELDS.some((field) => existing[field] !== model[field])
  )
}

/**
 * Fields still stored in Mongo but since deleted from the catalog.
 *
 * `$set` cannot express their removal: writing the whole document leaves the
 * old value in place, so an edge that is withdrawn in the catalog would keep
 * pointing at a model forever. They need an explicit `$unset`.
 *
 * The real case: if `claude-opus-4-6` ever stops declaring `replacedBy`, the
 * migration would keep remapping its pins on the strength of a value nobody
 * maintains any more.
 *
 * SCOPE — this is deliberately NOT a general `fieldsToUnset`. It solves one
 * problem: the deprecation lifecycle fields. The asymmetry is real and worth
 * knowing before someone assumes otherwise: `billingType` and `cost` are also
 * richer in Mongo than in the catalog, so if either is ever withdrawn from the
 * catalog it will likewise linger here forever. They are not included because
 * (a) they are not lifecycle data and (b) adding them would change the shape of
 * a fix that is already verified. When a fourth field needs withdrawal, the
 * move is to add it to `DEPRECATION_FIELDS` — or promote this into a general
 * helper — and bring its own test. Discovering that requirement by accident in
 * six months is the failure mode this note exists to prevent.
 */
export function deprecationFieldsToUnset(existing: Model, model: Model): string[] {
  return DEPRECATION_FIELDS.filter(
    (field) => existing[field] !== undefined && model[field] === undefined,
  )
}

export function catalogFeedsProvider(providerType: string, cloud: boolean = isCloudEdition()): boolean {
  return cloud || providerType !== "ollama"
}

export function catalogOrphanModelIds(
  providerType: string,
  models: { modelId: string }[],
  catalog: { modelId: string; provider: string }[],
  cloud: boolean = isCloudEdition(),
): string[] {
  if (!catalogFeedsProvider(providerType, cloud) || (!cloud && !catalog.some((m) => m.provider === providerType))) return []
  const known = new Set(catalog.map((m) => m.modelId))
  return models.filter((m) => !known.has(m.modelId)).map((m) => m.modelId)
}

// ============================================================================
// SYNC LOGIC
// ============================================================================

/**
 * Sync models with database
 */
async function syncModels(dryRun: boolean = false) {
  console.log("🔄 Syncing models with database...\n")

  const modelCount = MODEL_DEFINITIONS.length
  const providerCounts = MODEL_DEFINITIONS.reduce(
    (acc, m) => {
      acc[m.provider] = (acc[m.provider] || 0) + 1
      return acc
    },
    {} as Record<string, number>,
  )

  console.log(`📦 Model definitions: ${modelCount}`)
  Object.entries(providerCounts).forEach(([provider, count]) => {
    console.log(`   ${provider}: ${count} models`)
  })
  console.log("")

  // Load secrets and connect to MongoDB
  const secretsPath = join(__dirname_local, "../../../../.secrets")
  ;(secrets as any).basePath = secretsPath
  await secrets.load()

  const dbSecret = secrets.system("database") as { uri?: string; database?: string } | undefined
  const { uri: mongoUri, database: mongoDatabase } = resolveMongoTarget({
    envUri: process.env.MONGODB_URI,
    envDatabase: process.env.MONGODB_DATABASE,
    secretUri: dbSecret?.uri,
    secretDatabase: dbSecret?.database,
  })

  const mongoClient = new MongoClient(mongoUri)

  try {
    await mongoClient.connect()
    const db = mongoClient.db(mongoDatabase)
    const modelsCollection = db.collection<Model>("models")

    // Get existing entries
    const existing = await modelsCollection.find({}).toArray()
    const existingMap = new Map(existing.map((m) => [m.modelId, m]))

    console.log(`📊 Database has ${existing.length} existing models\n`)

    // Determine changes
    const toInsert: Model[] = []
    const toUpdate: Model[] = []
    const toKeep: string[] = []
    const now = new Date().toISOString()

    for (const modelDef of MODEL_DEFINITIONS) {
      const model: Model = {
        ...modelDef,
        createdAt: now,
        updatedAt: now,
      }

      const existingModel = existingMap.get(model.modelId)

      if (!existingModel) {
        toInsert.push(model)
      } else {
        // Check if update needed
        const needsUpdate = needsModelUpdate(existingModel, model)

        if (needsUpdate) {
          model.createdAt = existingModel.createdAt
          model.updatedAt = now
          toUpdate.push(model)
        } else {
          toKeep.push(model.modelId)
        }
      }
    }

    // Find orphaned models (in DB but not in definitions)
    const definedIds = new Set(MODEL_DEFINITIONS.map((m) => m.modelId))
    const orphans = existing.filter((m) => !definedIds.has(m.modelId))

    // Report changes
    console.log("📋 Changes:")

    if (toInsert.length > 0) {
      console.log(`\n  New models (${toInsert.length}):`)
      toInsert.forEach((m) => console.log(`    + ${m.modelId} (${m.name}) [${m.provider}]`))
    }

    if (toUpdate.length > 0) {
      console.log(`\n  Updated models (${toUpdate.length}):`)
      toUpdate.forEach((m) => console.log(`    ~ ${m.modelId} (${m.name})`))
    }

    if (toKeep.length > 0) {
      console.log(`\n  Unchanged models (${toKeep.length}):`)
      toKeep.forEach((id) => console.log(`    = ${id}`))
    }

    if (orphans.length > 0) {
      console.log(`\n  ⚠️  Orphaned models in DB (not in definitions):`)
      orphans.forEach((m) => console.log(`    ? ${m.modelId} (${m.name})`))
      console.log("    Note: These will be REMOVED from the database.")
    }

    // Apply changes
    if (dryRun) {
      console.log("\n🔍 DRY RUN - No changes applied\n")
    } else {
      console.log("\n💾 Applying changes...")

      // Insert new models
      if (toInsert.length > 0) {
        await modelsCollection.insertMany(toInsert)
        console.log(`  Inserted ${toInsert.length} new models`)
      }

      // Update existing models
      for (const model of toUpdate) {
        // A `$set` writes the whole document, which cannot remove a field: a
        // `replacedBy` deleted from the catalog would keep its old value in
        // Mongo forever, and the migration would go on remapping pins against a
        // value nobody maintains. `$unset` is the only way to express removal.
        const stored = existingMap.get(model.modelId)
        const toUnset = stored ? deprecationFieldsToUnset(stored, model) : []

        if (toUnset.length > 0) {
          // `""` is the driver's own idiom for "unset this path" (the UnsetSetting
          // union is `"" | true | 1`); a plain string does not typecheck.
          const unset: Record<string, ""> = Object.fromEntries(
            toUnset.map((field) => [field, "" as const]),
          )
          await modelsCollection.updateOne(
            { modelId: model.modelId },
            { $set: model, $unset: unset },
          )
          console.log(`    - ${model.modelId}: unset withdrawn field(s) ${toUnset.join(", ")}`)
        } else {
          await modelsCollection.updateOne({ modelId: model.modelId }, { $set: model })
        }
      }
      if (toUpdate.length > 0) {
        console.log(`  Updated ${toUpdate.length} models`)
      }

      // Remove orphaned models
      if (orphans.length > 0) {
        const orphanIds = orphans.map((m) => m.modelId)
        await modelsCollection.deleteMany({ modelId: { $in: orphanIds } })
        console.log(`  Removed ${orphans.length} orphaned models`)
      }

      // Sync user_providers — propagate active model IDs to each provider instance
      console.log("\n🔄 Syncing user providers...")
      const userProvidersCollection = db.collection("user_providers")
      const activeModelsByProvider = new Map<string, { modelId: string; modelString: string; capabilities: any; context: any }[]>()
      for (const model of MODEL_DEFINITIONS) {
        if (model.status === "active") {
          const list = activeModelsByProvider.get(model.provider) || []
          list.push({
            modelId: model.modelId,
            modelString: model.modelString,
            capabilities: model.capabilities,
            context: model.context,
          })
          activeModelsByProvider.set(model.provider, list)
        }
      }

      const userProviders = await userProvidersCollection.find({}).toArray()
      let providersUpdated = 0
      for (const up of userProviders) {
        const activeModels = activeModelsByProvider.get(up.providerType)
        if (!activeModels || !catalogFeedsProvider(up.providerType)) continue

        const currentModelIds = new Set((up.models || []).map((m: any) => m.modelId))
        const modelsToAdd = activeModels.filter((m) => !currentModelIds.has(m.modelId))

        if (modelsToAdd.length > 0) {
          await userProvidersCollection.updateOne(
            { providerId: up.providerId },
            { $addToSet: { models: { $each: modelsToAdd } } }
          )
          providersUpdated++
        }
      }
      console.log(`  Updated ${providersUpdated} user providers with new model IDs`)

      // Repair incomplete model entries (missing modelString/capabilities/context)
      const fullModelMap = new Map(MODEL_DEFINITIONS.map((m) => [m.modelId, m]))
      const providersForRepair = await userProvidersCollection.find({}).toArray()
      let providersRepaired = 0
      for (const up of providersForRepair) {
        const currentModels = up.models || []
        let needsRepair = false
        const repairedModels = currentModels.map((m: any) => {
          const full = fullModelMap.get(m.modelId)
          if (full && (!m.modelString || !m.capabilities || !m.context)) {
            needsRepair = true
            return {
              modelId: full.modelId,
              modelString: full.modelString,
              capabilities: full.capabilities,
              context: full.context,
            }
          }
          return m
        })
        if (needsRepair) {
          await userProvidersCollection.updateOne(
            { providerId: up.providerId },
            { $set: { models: repairedModels } },
          )
          providersRepaired++
        }
      }
      if (providersRepaired > 0) {
        console.log(`  Repaired incomplete model entries in ${providersRepaired} user providers`)
      }

      // Clean up orphaned modelIds from user_providers (modelIds no longer in definitions)
      const allUserProviders = await userProvidersCollection.find({}).toArray()
      let providersCleaned = 0
      for (const up of allUserProviders) {
        const removeIds = catalogOrphanModelIds(up.providerType, up.models || [], MODEL_DEFINITIONS)
        if (removeIds.length > 0) {
          await userProvidersCollection.updateOne(
            { providerId: up.providerId },
            { $pull: { models: { modelId: { $in: removeIds } } } } as any
          )
          providersCleaned++
        }
      }
      if (providersCleaned > 0) {
        console.log(`  Cleaned up orphaned models from ${providersCleaned} user providers`)
      }

      console.log("\n✅ Sync complete!\n")
    }

    // Summary
    const activeCount = MODEL_DEFINITIONS.filter((m) => m.status === "active").length
    const disabledCount = MODEL_DEFINITIONS.filter((m) => m.status === "disabled").length

    console.log("📊 Summary:")
    console.log(`  Total models defined: ${MODEL_DEFINITIONS.length}`)
    console.log(`  Active: ${activeCount}`)
    console.log(`  Disabled: ${disabledCount}`)
    console.log(`  Inserted: ${toInsert.length}`)
    console.log(`  Updated: ${toUpdate.length}`)
    console.log(`  Unchanged: ${toKeep.length}`)
    if (orphans.length > 0) {
      console.log(`  Removed orphans: ${orphans.length}`)
    }

    // Provider breakdown
    console.log("\n📊 By Provider:")
    const providers = [...new Set(MODEL_DEFINITIONS.map((m) => m.provider))]
    for (const provider of providers) {
      const providerModels = MODEL_DEFINITIONS.filter((m) => m.provider === provider)
      const active = providerModels.filter((m) => m.status === "active").length
      const total = providerModels.length
      console.log(`  ${provider}: ${active}/${total} active`)
    }
  } catch (error) {
    console.error("Error syncing models:", error)
    throw error
  } finally {
    await mongoClient.close()
  }
}

// Run if called directly
// Note: import.meta.main doesn't work with tsx on Node < 21 (undefined there —
// Bun and Node >= 21 define it), so we check if this is the main module too.
const isMain = import.meta.url === `file://${process.argv[1]}` || import.meta.main
if (isMain) {
  const args = process.argv.slice(2)
  const dryRun = args.includes("--dry-run")

  syncModels(dryRun)
    .then(() => process.exit(0))
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
}

export { syncModels, MODEL_DEFINITIONS }
