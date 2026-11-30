/**
 * sync-models — the catalog→Mongo diff
 *
 * This file exists because of a bug that ran silent for weeks.
 *
 * `sync-models` decides whether to rewrite a model document by comparing the
 * catalog entry against the stored one field by field. `replacedBy`,
 * `deprecatedAt` and `retiresAt` were NOT in that comparison, so editing them in
 * the catalog changed nothing: the field was reported "unchanged" and never
 * written. It landed only by accident, on rows where some unrelated field
 * happened to differ too, because the write sends the whole document.
 *
 * Measured on RAW 2026-11-15 — the catalog declared 11 `replacedBy` edges, Mongo
 * held 4:
 *
 *   claude-sonnet-4-5 -> claude-sonnet-5    present  (status changed, dragged it in)
 *   claude-opus-4-5   -> claude-opus-5      present  (cost changed, dragged it in)
 *   claude-haiku-4-5  -> claude-haiku-5-5   present
 *   claude-opus-4-6/4-7/4-8, claude-sonnet-4-6, claude-fable-5
 *                                           ABSENT   (nothing else differed)
 *
 * The consequence is not cosmetic: migration 20261114_001 derives its remap map
 * from `MODEL_DEFINITIONS`, but the RESOLVER reads the stored document. A
 * half-written catalog means an agent pinned to a dying model is told to move to
 * a successor that the database does not know about.
 *
 * The fix has two halves, both pinned below:
 *   - `needsModelUpdate()` must NOTICE a deprecation-only change
 *   - `deprecationFieldsToUnset()` must express its REMOVAL ($set cannot)
 */

import { describe, expect, it } from "bun:test"
import { deprecationFieldsToUnset, needsModelUpdate } from "../../src/scripts/sync-models"
import { MODEL_DEFINITIONS } from "../../src/models/definitions"
import type { Model } from "../../src/types/database"

/** A stored document for a catalog entry, with its timestamps attached. */
function stored(modelId: string): Model {
  const def = MODEL_DEFINITIONS.find((m) => m.modelId === modelId)
  if (!def) throw new Error(`fixture: ${modelId} is not in the catalog`)
  return { ...def, createdAt: "t0", updatedAt: "t0" } as Model
}

/** The catalog entry as sync-models builds it, with fresh timestamps. */
function fromCatalog(modelId: string): Model {
  return { ...stored(modelId), createdAt: "t0", updatedAt: "t1" }
}

describe("sync-models diff", () => {
  it("reports an unchanged model as unchanged", () => {
    // Baseline: if this ever regresses, every model is rewritten on every run
    // and `updatedAt` becomes meaningless as a "did anything change" signal.
    const model = fromCatalog("claude-opus-5")
    expect(needsModelUpdate(stored("claude-opus-5"), model)).toBe(false)
    expect(deprecationFieldsToUnset(stored("claude-opus-5"), model)).toEqual([])
  })

  it("detects a change that touches ONLY replacedBy", () => {
    // THE regression. Everything else is identical, so before the fix this row
    // was skipped and the edge never reached Mongo.
    const model = fromCatalog("claude-opus-4-6")
    const existing = stored("claude-opus-4-6")
    delete (existing as Partial<Model>).replacedBy

    expect(needsModelUpdate(existing, model)).toBe(true)
  })

  it("detects a change that touches ONLY deprecatedAt", () => {
    const model = fromCatalog("claude-sonnet-4-5")
    const existing = stored("claude-sonnet-4-5")
    delete (existing as Partial<Model>).deprecatedAt

    expect(needsModelUpdate(existing, model)).toBe(true)
  })

  it("detects a change that touches ONLY retiresAt", () => {
    const model = fromCatalog("claude-sonnet-4-5")
    const existing = stored("claude-sonnet-4-5")
    delete (existing as Partial<Model>).retiresAt

    expect(needsModelUpdate(existing, model)).toBe(true)
  })

  it("detects a CHANGED edge, not just a new one", () => {
    // Repointing an existing model at a different successor is the edit someone
    // makes when they get the migration map wrong. The stored value is present
    // but stale, which is the case a mere existence check would miss.
    const model = fromCatalog("claude-sonnet-4-6")
    const existing = stored("claude-sonnet-4-6")
    existing.replacedBy = "claude-sonnet-4-5"

    expect(needsModelUpdate(existing, model)).toBe(true)
  })

  it("asks for an $unset when an edge is withdrawn from the catalog", () => {
    // `claude-opus-5` declares no `replacedBy`; a document that has one is
    // holding a value the catalog has disowned. `$set` would leave it behind.
    const model = fromCatalog("claude-opus-5")
    const existing = stored("claude-opus-5")
    existing.replacedBy = "claude-opus-5-5"

    expect(needsModelUpdate(existing, model)).toBe(true)
    expect(deprecationFieldsToUnset(existing, model)).toEqual(["replacedBy"])
  })

  it("unsets all three withdrawal fields together", () => {
    const model = fromCatalog("claude-opus-5")
    const existing = stored("claude-opus-5")
    existing.replacedBy = "claude-opus-5-5"
    existing.deprecatedAt = "2026-01-01"
    existing.retiresAt = "2026-06-01"

    expect(deprecationFieldsToUnset(existing, model)).toEqual([
      "replacedBy",
      "deprecatedAt",
      "retiresAt",
    ])
  })

  it("leaves a matching deprecation field alone", () => {
    // Both sides declare the edge: nothing to write, nothing to unset. Without
    // this, the $unset branch would fire every run and bump updatedAt forever.
    const model = fromCatalog("claude-sonnet-4-5")
    const existing = stored("claude-sonnet-4-5")

    expect(needsModelUpdate(existing, model)).toBe(false)
    expect(deprecationFieldsToUnset(existing, model)).toEqual([])
  })

  it("does not unset an absent field", () => {
    // Both sides undefined: nothing stored, nothing to clean up.
    const model = fromCatalog("claude-opus-5")
    expect(deprecationFieldsToUnset(stored("claude-opus-5"), model)).toEqual([])
  })

  it("covers every catalog edge — the diff must see all of them", () => {
    // Guards the SHAPE of the fix rather than one call: for every model in the
    // catalog that declares a replacedBy, a document missing it must be flagged
    // for update. If a future refactor narrows the diff again, this fails with
    // the full list instead of one example.
    const missed: string[] = []
    for (const def of MODEL_DEFINITIONS.filter((m) => m.replacedBy)) {
      const model = fromCatalog(def.modelId)
      const existing = stored(def.modelId)
      delete (existing as Partial<Model>).replacedBy
      if (!needsModelUpdate(existing, model)) missed.push(def.modelId)
    }

    expect(MODEL_DEFINITIONS.filter((m) => m.replacedBy).length).toBeGreaterThan(0)
    expect(missed).toEqual([])
  })

  it("still detects a plain status flip (no behaviour lost in the refactor)", () => {
    // The refactor moved the whole comparison into the helper. This is the
    // assertion that the pre-existing clauses came along with it.
    const model = fromCatalog("claude-haiku-4-5")
    const existing = stored("claude-haiku-4-5")
    existing.status = "deprecated"

    expect(needsModelUpdate(existing, model)).toBe(true)
  })
})
