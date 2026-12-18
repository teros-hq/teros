import type { Db } from 'mongodb'
import type { Migration } from './types.js'

const RENAMES = [
  { mcaId: 'app.teros.core', old: /^(core(-\d+)?|teros-core-for-apps)$/, name: 'teros' },
  { mcaId: 'app.company-os', old: /^company-os-\d+$/, name: 'company-os' },
]

export async function renameStationAppDefaults(db: Db): Promise<string[]> {
  const apps = db.collection('apps')
  const renamed: string[] = []
  for (const r of RENAMES) {
    const installs = await apps
      .find({ mcaId: r.mcaId, name: r.old, relayOf: { $exists: false }, movedFrom: { $exists: false } })
      .toArray()
    for (const app of installs) {
      if (await apps.findOne({ ownerId: app.ownerId, name: r.name })) continue
      await apps.updateOne({ _id: app._id }, { $set: { name: r.name, updatedAt: new Date().toISOString() } })
      renamed.push(`${app.ownerId}:${app.name}->${r.name}`)
    }
  }
  return renamed
}

const migration: Migration = {
  description: 'Rename installs of Teros (app.teros.core) and Company OS that kept an old default name (core-2, teros-core-for-apps, company-os-2)',

  async up(db: Db): Promise<void> {
    const renamed = await renameStationAppDefaults(db)
    console.log(`[20261217_061] renamed ${renamed.length} app(s): ${renamed.join(', ') || 'none'}`)
  },
}

export default migration
