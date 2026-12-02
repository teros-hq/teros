/**
 * Integration test: read state is per person (CHAN-REQ-5). One member reading a
 * shared conversation does not mark it read for another, and the migration keeps
 * the old per-channel read time as the owner's.
 *
 * Uses the ephemeral test MongoDB (MONGODB_URI, default :27019). Skips silently if
 * unreachable, except in CI.
 */
import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import migration from "../../src/migrations/20261201_001_channel_reads_per_person"
import { ChannelManager } from "../../src/services/channel-manager"

const URI = process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27019"
const DB_NAME = `teros_test_channel_reads_${Date.now()}`

let client: MongoClient
let db: Db
let available = false

const ts = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString()

beforeAll(async () => {
  try {
    client = await MongoClient.connect(URI, { serverSelectionTimeoutMS: 3000 })
    db = client.db(DB_NAME)
    available = true
  } catch {
    console.warn("[channel reads test] Mongo unreachable — skipping")
    if (process.env.CI)
      throw new Error("MongoDB is unreachable: in CI this suite must run, not skip")
  }
})

afterAll(async () => {
  if (available) {
    await db.dropDatabase()
    await client.close()
  }
})

async function unreadFor(
  manager: ChannelManager,
  userId: string,
  channelId: string,
): Promise<number> {
  const { channels } = await manager.listUserChannels(userId as never, undefined, {
    workspaceId: "ws_1",
  })
  return (channels as any[]).find((c) => c.channelId === channelId)?.unreadCount
}

describe("read state per person", () => {
  it("[CHAN-AC-10] a member reading a shared conversation does not mark it read for another member", async () => {
    if (!available) return
    await db
      .collection("workspaces")
      .insertOne({ workspaceId: "ws_1", ownerId: "u_a", status: "active" })
    await db
      .collection("workspace_members")
      .insertOne({ workspaceId: "ws_1", userId: "u_b", status: "active" })
    await db.collection("channels").insertOne({
      channelId: "ch_shared",
      workspaceId: "ws_1",
      userId: "u_a",
      agentId: "agent_1",
      scope: "shared",
      status: "active",
      metadata: { name: "shared" },
      lastMessageAt: ts(2),
      updatedAt: ts(2),
    })
    await db.collection("channel_messages").insertMany([
      {
        messageId: "m1",
        channelId: "ch_shared",
        workspaceId: "ws_1",
        role: "assistant",
        timestamp: ts(1),
        content: { type: "text", text: "one" },
      },
      {
        messageId: "m2",
        channelId: "ch_shared",
        workspaceId: "ws_1",
        role: "assistant",
        timestamp: ts(2),
        content: { type: "text", text: "two" },
      },
    ])
    const manager = new ChannelManager(db, {} as never)

    await manager.markChannelAsRead("ch_shared" as never, "u_a" as never)

    expect(await unreadFor(manager, "u_a", "ch_shared")).toBe(0)
    expect(await unreadFor(manager, "u_b", "ch_shared")).toBe(2)
    expect(
      await db
        .collection("channels")
        .findOne({ channelId: "ch_shared", lastReadAt: { $exists: true } }),
    ).toBeNull()
  })

  it("[CHAN-AC-10] the migration keeps a channel's read time as its owner's and removes it from the channel", async () => {
    if (!available) return
    await db.collection("channels").insertMany([
      { channelId: "ch_old", workspaceId: "ws_1", userId: "u_a", lastReadAt: ts(5) },
      { channelId: "ch_blank", workspaceId: "ws_1", userId: "u_a", lastReadAt: "" },
      { channelId: "ch_newer", workspaceId: "ws_1", userId: "u_a", lastReadAt: ts(1) },
    ])
    await db
      .collection("channel_reads")
      .insertOne({ workspaceId: "ws_1", channelId: "ch_newer", userId: "u_a", lastReadAt: ts(9) })

    await migration.up(db)
    await migration.up(db)

    const read = async (channelId: string) =>
      (await db.collection("channel_reads").findOne({ channelId, userId: "u_a" }))?.lastReadAt
    expect(await read("ch_old")).toBe(ts(5))
    expect(await read("ch_blank")).toBeUndefined()
    expect(await read("ch_newer")).toBe(ts(9))
    expect(await db.collection("channels").countDocuments({ lastReadAt: { $exists: true } })).toBe(
      0,
    )
    expect(await db.collection("channel_reads").countDocuments({ channelId: "ch_old" })).toBe(1)
  })
  it("[CHAN-AC-13] counts only the assistant's text replies, not its tool executions", async () => {
    if (!available) return
    await db.collection("channels").insertOne({
      channelId: "ch_tools",
      workspaceId: "ws_1",
      userId: "u_a",
      agentId: "agent_1",
      scope: "personal",
      status: "active",
      metadata: { name: "tools" },
      lastMessageAt: ts(9),
      updatedAt: ts(9),
    })
    const kinds = ["text", "tool_execution", "tool_execution", "text", "tool_execution", "tool_execution", "tool_execution", "text"]
    await db.collection("channel_messages").insertMany(
      kinds.map((type, i) => ({
        messageId: `t${i}`,
        channelId: "ch_tools",
        workspaceId: "ws_1",
        role: "assistant",
        timestamp: ts(i + 1),
        content: { type },
      })),
    )
    const manager = new ChannelManager(db, {} as never)
    expect(await manager.getUnreadCount("ch_tools" as never, "u_a" as never)).toBe(3)
    expect(await unreadFor(manager, "u_a", "ch_tools")).toBe(3)
  })
})
