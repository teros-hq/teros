import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Task nodes gain the review conversation (APO-REQ-6): `reviewChannelId`
 * (the agent reviewer's conversation tied to the task, separate from the work
 * conversation) and `reviewPending` (the current review round waits for the
 * reviewer's autoplay). Both are read as required, so every node written
 * before they existed gets them explicitly: no review conversation, and no
 * round waiting — a task already in review was told to its reviewer by the
 * previous note in its latest conversation, so the migration does not start
 * a second review of it.
 *
 * Idempotent: only nodes without each field are written. `down` removes both.
 *
 * @spec APO-REQ-6
 */
const migration: Migration = {
  description: 'Tasks: reviewChannelId = null and reviewPending = false on every node that lacks them (APO-REQ-6).',

  async up(db: Db): Promise<void> {
    const nodes = db.collection('todo_nodes')
    const channel = await nodes.updateMany({ reviewChannelId: { $exists: false } }, { $set: { reviewChannelId: null } })
    const pending = await nodes.updateMany({ reviewPending: { $exists: false } }, { $set: { reviewPending: false } })
    console.log(
      `[Migration 20261126_007] todo_nodes: reviewChannelId set on ${channel.modifiedCount}, reviewPending on ${pending.modifiedCount} node(s)`,
    )
  },

  async down(db: Db): Promise<void> {
    await db.collection('todo_nodes').updateMany({}, { $unset: { reviewChannelId: '', reviewPending: '' } })
  },
}

export default migration
