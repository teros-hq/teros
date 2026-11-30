import type { Db } from 'mongodb'
import type { Migration } from './types.js'

const migration: Migration = {
  description: 'Not part of this edition; kept so the migration list stays the same.',

  async up(_db: Db): Promise<void> {},

  async down(_db: Db): Promise<void> {},
}

export default migration
