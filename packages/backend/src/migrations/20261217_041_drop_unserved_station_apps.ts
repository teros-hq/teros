import type { Db } from 'mongodb'
import { MCA_MOVES } from '@teros/shared'
import type { Migration } from './types.js'

export const RELEASE_STATION_APP_IDS = [
  'app.company-os',
  'app.hello',
  'app.teros.core',
  'app.teros.datetime',
  'app.teros.guide',
]

export const UNSERVED_STATION_APP_IDS = [...new Set(MCA_MOVES.map((m) => m.appId))].filter(
  (id) => !RELEASE_STATION_APP_IDS.includes(id),
)

export interface UnservedCleanup {
  catalogRemoved: number
  keptInstalled: string[]
}

export async function dropUnservedStationApps(db: Db): Promise<UnservedCleanup> {
  const keptInstalled = ((await db
    .collection('apps')
    .distinct('mcaId', { mcaId: { $in: UNSERVED_STATION_APP_IDS } })) as string[]).sort()
  const removable = UNSERVED_STATION_APP_IDS.filter((id) => !keptInstalled.includes(id))
  const catalog = db.collection('mca_catalog')
  const removed = await catalog.deleteMany({ mcaId: { $in: removable }, 'runtime.transport': 'agent-apps' })
  await catalog.updateMany(
    { mcaId: { $in: keptInstalled }, 'runtime.transport': 'agent-apps' },
    { $set: { status: 'disabled', 'availability.hidden': true, updatedAt: new Date().toISOString() } },
  )
  return { catalogRemoved: removed.deletedCount, keptInstalled }
}

const migration: Migration = {
  description: 'Drop the catalog rows of the Station apps the 1.7.0 Station no longer serves and disable the installed ones',

  async up(db: Db): Promise<void> {
    const result = await dropUnservedStationApps(db)
    console.log(
      `[20261217_041] removed ${result.catalogRemoved} catalog row(s); kept, installed: ${result.keptInstalled.join(', ') || 'none'}`,
    )
  },
}

export default migration
