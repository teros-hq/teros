import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Tasks autoplay runners gain `pickUnplanned` (TODOAP-REQ-33): whether the
 * runner also picks up tasks with no planned day. The field is read as
 * required, so every runner written before it existed gets the default,
 * `false`.
 *
 * It runs after 20261126_001_unified_task_tree on purpose: the runners that
 * migration leaves for the agents that played on a board are written with
 * `pickUnplanned: true` (UTT-REQ-20) and are not touched here; a runner an
 * agent already had is kept unchanged by that migration and receives `false`
 * from this one.
 *
 * Idempotent: only runners without the field are written. `down` removes the
 * field.
 *
 * @spec TODOAP-REQ-33
 */
const migration: Migration = {
  description: 'Tasks autoplay: pickUnplanned = false on every runner that lacks it (TODOAP-REQ-33).',

  async up(db: Db): Promise<void> {
    const res = await db
      .collection('todo_autoplay_runners')
      .updateMany({ pickUnplanned: { $exists: false } }, { $set: { pickUnplanned: false } })
    console.log(`[Migration 20261126_003] todo_autoplay_runners: pickUnplanned set on ${res.modifiedCount} runner(s)`)
  },

  async down(db: Db): Promise<void> {
    await db.collection('todo_autoplay_runners').updateMany({}, { $unset: { pickUnplanned: '' } })
  },
}

export default migration
