import type { Db } from 'mongodb'
import type { Migration } from './types.js'

const migration: Migration = {
  description:
    'Teros sizes (TPROV): size routes on every Teros provider config, size models in the catalogue, ' +
    'teros provider snapshots refreshed, old teros ids remapped to sizes.',

  async up(_db: Db): Promise<void> {
    console.log('[Migration] teros sizes: the Teros provider is not part of this edition, nothing to do')
  },

  async down(_db: Db): Promise<void> {},
}

export default migration
