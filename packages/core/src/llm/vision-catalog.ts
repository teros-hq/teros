/**
 * Vision capability catalog (in-process snapshot of `models.capabilities.vision`).
 *
 * WHY: whether a model accepts images is a property of the model catalog
 * (`models` collection, seeded from packages/backend/src/models/providers/*),
 * not of its name. Matching substrings against model names rots on every model
 * generation (it already dropped every image for claude 4.x and again for 5.x).
 *
 * `@teros/core` cannot import the backend, so the backend pushes a snapshot of
 * the catalog here (`setVisionCatalog`) at startup and refreshes it on a timer.
 * `ImagePipeline.supportsVision` then resolves from this in-memory Map — O(1),
 * no database access on the per-request path.
 *
 * CATALOG OR NOTHING: there is no name-pattern fallback. A model absent from the
 * snapshot is reported as undeclared (`found: false`) — callers must treat that
 * as "unknown", never guess a capability from the name. A catalog that contradicts
 * itself (same key, different `vision`) is a data error: `setVisionCatalog`
 * throws and the previous snapshot is left untouched.
 */

export interface VisionCatalogEntry {
  /** Internal catalog id (e.g. 'claude-sonnet-4-5'). */
  modelId?: string
  /** Upstream model string (e.g. 'claude-sonnet-4-5-20250929'). */
  modelString: string
  /** `capabilities.vision` as declared by the catalog. */
  vision: boolean
}

export interface VisionLookup {
  found: boolean
  /** Declared vision when found. */
  vision?: boolean
}

const normalize = (key: string): string => key.trim().toLowerCase()

/** key (lowercased modelString / modelId) -> declared vision. */
let snapshot: Map<string, boolean> = new Map()

/**
 * Replace the catalog snapshot atomically. Keys are modelString AND modelId
 * (exact, case-insensitive). If two entries share a key and disagree, throws
 * (the snapshot is only swapped once the whole input validated).
 */
export function setVisionCatalog(entries: readonly VisionCatalogEntry[]): void {
  const next = new Map<string, boolean>()
  for (const entry of entries) {
    for (const raw of [entry.modelString, entry.modelId]) {
      if (!raw) continue
      const key = normalize(raw)
      if (!key) continue
      const prev = next.get(key)
      if (prev !== undefined && prev !== entry.vision) {
        throw new Error(
          `Vision catalog contradicts itself for key "${key}": declared both vision=${prev} and vision=${entry.vision}`,
        )
      }
      next.set(key, entry.vision)
    }
  }
  snapshot = next
}

/** Look a model up in the catalog snapshot (no I/O). */
export function lookupCatalogVision(modelString: string): VisionLookup {
  const hit = snapshot.get(normalize(modelString))
  return hit === undefined ? { found: false } : { found: true, vision: hit }
}

/** Number of keys in the snapshot (diagnostics / tests). */
export function visionCatalogSize(): number {
  return snapshot.size
}

/** Drop the snapshot (tests). */
export function clearVisionCatalog(): void {
  snapshot = new Map()
}
