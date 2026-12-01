/**
 * Keeps core's in-memory vision-capability snapshot in sync with the `models`
 * collection (the catalog). `ImagePipeline.supportsVision` reads that snapshot,
 * so the per-request path never touches the database; only this loader does,
 * once at startup and then every REFRESH_MS.
 *
 * FAIL FAST: the initial load either succeeds or the boot aborts. There is no
 * previous-snapshot / name-pattern fallback at startup.
 */
import { setVisionCatalog, type VisionCatalogEntry } from '@teros/core'
import type { Db } from 'mongodb'
import { createLogger } from '../lib/logger'

const log = createLogger('vision-catalog-sync')

const REFRESH_MS = 5 * 60 * 1000

let refreshFailures = 0

/** Consecutive-or-total refresh failures since boot (diagnostics / alerting). */
export function getVisionCatalogRefreshFailures(): number {
  return refreshFailures
}

/**
 * Load every catalog row (any status: deprecated models can still be in use).
 * Any malformed row (no string modelString, no boolean capabilities.vision) or
 * contradiction is a data error and throws; the snapshot is only replaced if
 * the whole catalog validated.
 */
export async function loadVisionCatalog(db: Db): Promise<number> {
  const rows = await db
    .collection('models')
    .find({}, { projection: { provider: 1, modelId: 1, modelString: 1, 'capabilities.vision': 1 } })
    .toArray()
  const entries: VisionCatalogEntry[] = rows.map((r) => {
    const label = String(r.modelId ?? r.modelString ?? r._id)
    if (typeof r.provider !== 'string' || !r.provider) {
      throw new Error(`Vision catalog: row "${label}" has no string provider`)
    }
    if (typeof r.modelString !== 'string' || !r.modelString) {
      throw new Error(`Vision catalog: row "${label}" has no string modelString`)
    }
    if (typeof r.capabilities?.vision !== 'boolean') {
      throw new Error(`Vision catalog: row "${label}" (${r.modelString}) has no boolean capabilities.vision`)
    }
    return {
      provider: r.provider,
      modelId: r.modelId as string | undefined,
      modelString: r.modelString,
      vision: r.capabilities.vision as boolean,
    }
  })
  setVisionCatalog(entries)
  return entries.length
}

/**
 * One periodic refresh. A failure must not degrade capability: the current
 * snapshot is kept, the error is logged at error level and counted.
 */
export async function refreshVisionCatalogOnce(db: Db): Promise<void> {
  try {
    const n = await loadVisionCatalog(db)
    log.info({ models: n }, 'Vision capability catalog refreshed')
  } catch (err) {
    refreshFailures++
    log.error({ err, refreshFailures }, 'Vision catalog refresh failed; keeping current snapshot')
  }
}

/** Initial load (throws → boot aborts) + periodic refresh. */
export async function startVisionCatalogSync(db: Db): Promise<void> {
  const n = await loadVisionCatalog(db)
  log.info({ models: n }, 'Vision capability catalog loaded')
  setInterval(() => void refreshVisionCatalogOnce(db), REFRESH_MS).unref()
}
