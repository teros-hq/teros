import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Interface mode (FOCUS-REQ-1).
 *
 * Everyone who already has an account keeps the Teros they know: `advanced`.
 * Idempotent: a user that already carries a mode is left untouched. `down`
 * removes the field.
 *
 * @spec FOCUS-REQ-1
 */
const migration: Migration = {
  description: 'Interface mode (FOCUS): profile.interfaceMode = "advanced" for every user that lacks it.',

  async up(db: Db): Promise<void> {
    const res = await db
      .collection('users')
      .updateMany({ 'profile.interfaceMode': { $exists: false } }, { $set: { 'profile.interfaceMode': 'advanced' } })
    console.log(`[Migration] users: interfaceMode set on ${res.modifiedCount} user(s)`)
  },

  async down(db: Db): Promise<void> {
    await db.collection('users').updateMany({}, { $unset: { 'profile.interfaceMode': '' } })
  },
}

export default migration
