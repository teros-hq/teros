import type { Db } from 'mongodb'
import { AGENT_APP_STORAGE_INDEXES, LEGACY_AGENT_APP_STORAGE_UNIQUE, dropIndexIfExists, ensureIndex, indexOptions } from '../db/indexes.js'
import type { Migration } from './types.js'

const PREFIX = 'agent_app_storage_'

async function storageCollections(db: Db): Promise<string[]> {
  const listed = await db.listCollections({ name: { $regex: `^${PREFIX}` } }, { nameOnly: true }).toArray()
  return listed.map((c) => c.name as string)
}

async function sharedIds(db: Db, name: string): Promise<number> {
  const [found] = await db
    .collection(name)
    .aggregate([
      { $group: { _id: { i: '$_installationId', d: '$_documentId' }, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
      { $count: 'ids' },
    ])
    .toArray()
  return (found?.ids as number | undefined) ?? 0
}

const migration: Migration = {
  description: 'Agent App storage: the legacy unique index includes _stationId, so Station documents no longer clash with legacy ones',

  async up(db: Db): Promise<void> {
    const names = await storageCollections(db)
    for (const name of names) {
      for (const def of AGENT_APP_STORAGE_INDEXES) await ensureIndex(db, name, def.key, indexOptions(def))
      await dropIndexIfExists(db, name, LEGACY_AGENT_APP_STORAGE_UNIQUE.name)
    }
    console.log(`[20261214_001] storage unique index scoped by _stationId on ${names.length} collection(s)`)
  },

  async down(db: Db): Promise<void> {
    const names = await storageCollections(db)
    const clashes: string[] = []
    for (const name of names) {
      const ids = await sharedIds(db, name)
      if (ids) clashes.push(`${name} (${ids})`)
    }
    if (clashes.length)
      throw new Error(
        `[20261214_001] cannot be undone: documents share an installation and document id in ${clashes.join(', ')}; restore the pre-upgrade snapshot instead`,
      )
    for (const name of names) {
      await db.collection(name).createIndex(LEGACY_AGENT_APP_STORAGE_UNIQUE.key, indexOptions(LEGACY_AGENT_APP_STORAGE_UNIQUE))
    }
  },
}

export default migration
