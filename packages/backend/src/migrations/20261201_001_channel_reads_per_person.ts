import type { Db } from "mongodb"
import type { Migration } from "./types.js"

/**
 * Read state per person (CHAN-REQ-5): the single `lastReadAt` a channel carried
 * becomes the read time of the channel's owner in `channel_reads`, and leaves the
 * channel. Another member of a shared conversation starts with no read time, as
 * nobody recorded one for them.
 *
 * A channel without `workspaceId` (CHAN-REQ-13 says none exists) keeps its field
 * and is counted in the log, so the data error stays visible.
 *
 * Idempotent: the upsert never moves a newer read time back, and a second run
 * finds no channel with `lastReadAt`.
 *
 * @spec CHAN-REQ-5
 */
const migration: Migration = {
  description:
    "Read state per person: channels.lastReadAt moves to channel_reads for the owner (CHAN-REQ-5).",

  async up(db: Db): Promise<void> {
    const channels = db
      .collection("channels")
      .find(
        { lastReadAt: { $exists: true } },
        { projection: { _id: 0, channelId: 1, workspaceId: 1, userId: 1, lastReadAt: 1 } },
      )
    let moved = 0
    let dropped = 0
    let withoutWorkspace = 0
    for await (const channel of channels) {
      if (!channel.workspaceId) {
        withoutWorkspace++
        continue
      }
      if (typeof channel.lastReadAt === "string" && channel.lastReadAt && channel.userId) {
        await db.collection("channel_reads").updateOne(
          {
            workspaceId: channel.workspaceId,
            channelId: channel.channelId,
            userId: channel.userId,
          },
          { $max: { lastReadAt: channel.lastReadAt } },
          { upsert: true },
        )
        moved++
      } else {
        dropped++
      }
      await db
        .collection("channels")
        .updateOne({ channelId: channel.channelId }, { $unset: { lastReadAt: "" } })
    }
    console.log(
      `[Migration 20261201_001] channel_reads: ${moved} read time(s) moved, ${dropped} empty dropped, ${withoutWorkspace} channel(s) without workspace left as they were`,
    )
  },
}

export default migration
