import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * No delegation (APO-REQ-3): no conversation is woken by the end of another's
 * turn. A conversation created by `delegate-task` (a channel with
 * `originChannelId`) left two subscriptions of its parent in
 * `subscriptions_channel`: `channel:*` (notify) and `channel:turn_end` (wake),
 * each with the rule `{ channelId: <child> }`. They are removed, so a turn in
 * an old delegated conversation no longer wakes its parent. The conversations
 * themselves, and their `originChannelId`, stay (history).
 *
 * Only those two shapes are touched: the voice worker's subscriptions are
 * `channel:turn_start` / `channel:turn_end` in notify mode and are kept.
 *
 * Idempotent: a second run finds nothing. No `down`: the subscriptions served
 * a behaviour that no longer exists.
 *
 * @spec APO-REQ-3
 */
const migration: Migration = {
  description: 'No delegation: drop the parent subscriptions that delegated conversations left (APO-REQ-3).',

  async up(db: Db): Promise<void> {
    const children = db
      .collection('channels')
      .find(
        { originChannelId: { $type: 'string', $ne: '' } },
        { projection: { _id: 0, channelId: 1, originChannelId: 1 } },
      )
    let removed = 0
    for await (const child of children) {
      const res = await db.collection('subscriptions_channel').deleteMany({
        channelId: child.originChannelId,
        rules: { $elemMatch: { channelId: child.channelId } },
        $or: [
          { topic: 'channel:*', mode: 'notify' },
          { topic: 'channel:turn_end', mode: 'wake' },
        ],
      })
      removed += res.deletedCount
    }
    console.log(`[Migration 20261126_009] subscriptions_channel: ${removed} delegation subscription(s) removed`)
  },
}

export default migration
