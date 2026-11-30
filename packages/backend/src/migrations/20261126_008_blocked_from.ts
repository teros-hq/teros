import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Task nodes gain `blockedFrom` (APO-REQ-8): the state a blocked task was
 * blocked from, where unblocking returns it — `working` or `review`; null
 * while not blocked. It is read as required, so every node written before it
 * existed gets it explicitly: until now only `working` could move to
 * `blocked`, so a task already blocked was blocked from working; every other
 * node (any other state, groups, projects) gets null.
 *
 * Idempotent: only nodes without the field are written. `down` removes it.
 *
 * @spec APO-REQ-8
 */
const migration: Migration = {
  description: 'Tasks: blockedFrom = "working" on blocked tasks and null on every other node that lacks it (APO-REQ-8).',

  async up(db: Db): Promise<void> {
    const nodes = db.collection('todo_nodes')
    const blocked = await nodes.updateMany(
      { blockedFrom: { $exists: false }, state: 'blocked' },
      { $set: { blockedFrom: 'working' } },
    )
    const others = await nodes.updateMany({ blockedFrom: { $exists: false } }, { $set: { blockedFrom: null } })
    console.log(
      `[Migration 20261126_008] todo_nodes: blockedFrom "working" on ${blocked.modifiedCount} blocked task(s), null on ${others.modifiedCount} other node(s)`,
    )
  },

  async down(db: Db): Promise<void> {
    await db.collection('todo_nodes').updateMany({}, { $unset: { blockedFrom: '' } })
  },
}

export default migration
