/**
 * Copy each app manifest's `network` onto catalog rows that do not have one.
 *
 * Spawn reads `mca_catalog.network` and refuses a missing value (APPFLG-REQ-1).
 * Manifests declare the field. `sync-mcas` copies it, and boot does not run
 * that sync, so a deployment upgraded from before the field still has rows
 * without it. This runs before the server listens.
 *
 * The value is the manifest's. A row with no manifest, or a manifest that
 * does not declare `none`, `internal`, or `egress`, is left unchanged.
 * A row that already has one of those values is left unchanged.
 * There is no down: clearing the field would make spawn throw again, and a
 * row written by sync cannot be told apart from a row this migration filled.
 *
 * @spec APPFLG-REQ-4
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_NETWORKS, type AppNetwork } from '@teros/shared'
import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/** A manifest declared this network, or it did not declare a usable one. */
export type ManifestNetwork = AppNetwork | 'undeclared'

export interface NetworkFill {
  mcaId: string
  network: AppNetwork
}

export interface LeftMissing {
  mcaId: string
  reason: 'no-manifest' | 'manifest-omits-network' | 'not-an-id'
}

export interface BackfillResult {
  updated: NetworkFill[]
  leftMissing: LeftMissing[]
}

const MISSING_NETWORK = {
  $or: [
    { network: { $exists: false } },
    { network: null },
    { network: { $nin: [...APP_NETWORKS] } },
  ],
}

function isAppNetwork(value: unknown): value is AppNetwork {
  return typeof value === 'string' && (APP_NETWORKS as readonly string[]).includes(value)
}

function defaultMcasDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '../../../../mcas')
}

/**
 * `network` declared by each manifest in `mcasDir`, keyed by manifest id.
 * A manifest that omits the field, or declares something else, is
 * `undeclared`. It is not turned into `none`.
 *
 * @spec APPFLG-REQ-4
 */
export function readManifestNetworks(mcasDir: string): Map<string, ManifestNetwork> {
  if (!existsSync(mcasDir)) {
    throw new Error(`Cannot backfill app network: MCA directory not found at ${mcasDir}`)
  }

  const declared = new Map<string, ManifestNetwork>()
  let manifestFiles = 0

  for (const entry of readdirSync(mcasDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('mca.')) continue
    const manifestPath = join(mcasDir, entry.name, 'manifest.json')
    if (!existsSync(manifestPath)) continue
    manifestFiles += 1
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(manifestPath, 'utf8'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[20261207_006] ${entry.name}: manifest could not be read (${message})`)
      continue
    }
    const manifest = parsed && typeof parsed === 'object' ? (parsed as { id?: unknown; network?: unknown }) : {}
    if (typeof manifest.id !== 'string' || manifest.id === '') {
      console.warn(`[20261207_006] ${entry.name}: manifest has no id`)
      continue
    }
    declared.set(manifest.id, isAppNetwork(manifest.network) ? manifest.network : 'undeclared')
  }

  if (manifestFiles === 0) {
    throw new Error(`Cannot backfill app network: no manifests in ${mcasDir}`)
  }
  return declared
}

/**
 * Set `network` on catalog rows that lack a usable value, from the manifest
 * with the same id. Does not replace a value that is already
 * `none`, `internal`, or `egress`. Does not invent one.
 *
 * @spec APPFLG-REQ-4
 */
export async function backfillCatalogNetwork(db: Db, mcasDir: string): Promise<BackfillResult> {
  const declared = readManifestNetworks(mcasDir)
  const catalog = db.collection('mca_catalog')
  const rows = await catalog.find({}, { projection: { mcaId: 1, network: 1 } }).toArray()
  const updated: NetworkFill[] = []
  const leftMissing: LeftMissing[] = []
  const now = new Date().toISOString()

  for (const row of rows) {
    if (isAppNetwork(row.network)) continue
    if (typeof row.mcaId !== 'string' || row.mcaId === '') {
      leftMissing.push({ mcaId: String(row.mcaId), reason: 'not-an-id' })
      continue
    }
    const manifestNetwork = declared.get(row.mcaId)
    if (manifestNetwork === undefined) {
      leftMissing.push({ mcaId: row.mcaId, reason: 'no-manifest' })
      continue
    }
    if (manifestNetwork === 'undeclared') {
      leftMissing.push({ mcaId: row.mcaId, reason: 'manifest-omits-network' })
      continue
    }
    const result = await catalog.updateOne(
      { _id: row._id, ...MISSING_NETWORK },
      { $set: { network: manifestNetwork, updatedAt: now } },
    )
    if (result.modifiedCount === 1) {
      updated.push({ mcaId: row.mcaId, network: manifestNetwork })
    }
  }

  return { updated, leftMissing }
}

const migration: Migration = {
  description:
    'Copy each app manifest network onto mca_catalog rows that have none. Does not grant internal or egress when the manifest does not declare one.',

  async up(db: Db): Promise<void> {
    const { updated, leftMissing } = await backfillCatalogNetwork(db, defaultMcasDir())
    console.log(
      `[20261207_006] set network on ${updated.length} catalog row(s); left ${leftMissing.length} unchanged`,
    )
    for (const row of updated) {
      console.log(`[20261207_006] ${row.mcaId} -> ${row.network}`)
    }
    for (const row of leftMissing) {
      console.warn(`[20261207_006] ${row.mcaId} left without network (${row.reason})`)
    }
  },
}

export default migration
