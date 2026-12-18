import type { Db } from 'mongodb'
import { dropUnservedStationApps } from './20261217_041_drop_unserved_station_apps.js'
import type { Migration } from './types.js'

const migration: Migration = {
  description: 'Drop the catalog row of Hello, which the 1.7.0 Station no longer serves, and disable it where installed',

  async up(db: Db): Promise<void> {
    const result = await dropUnservedStationApps(db, ['app.hello'])
    console.log(
      `[20261217_051] removed ${result.catalogRemoved} catalog row(s); kept, installed: ${result.keptInstalled.join(', ') || 'none'}`,
    )
  },
}

export default migration
