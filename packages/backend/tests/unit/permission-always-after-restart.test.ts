/**
 * "Allow always" decides the pending requests of the tool that the person may
 * decide, also after a restart, when nothing of them is in memory: theirs,
 * recent, in an open conversation. Every other one stays pending.
 *
 * @spec PERMB-REQ-3
 * @spec PERMB-REQ-5
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import { ALWAYS_DECISION_MAX_AGE_MS, createPermissionManager } from "../../src/handlers/message/permission-manager"
import { MessageHandler } from "../../src/handlers/message-handler"
import { buildToolStatusContent, persistToolStatusFields } from "../../src/handlers/message/streaming-state"

let client: MongoClient
let db: Db

beforeAll(async () => {
  client = await MongoClient.connect(process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27019")
  db = client.db(`permission_always_${Date.now()}`)
})
afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

const ME = "user_marius"
const OTHER = "user_member"
const APP = "app_cos"
const TOOL = "company-os_update-stack"
const recent = () => new Date(Date.now() - 60_000).toISOString()
const weeksAgo = () => new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString()

beforeEach(async () => {
  await db.collection("channel_messages").deleteMany({})
  await db.collection("channels").deleteMany({})
  await db.collection("workspaces").deleteMany({})
  await db.collection("workspaces").insertMany([
    { workspaceId: "ws_live", status: "active" },
    { workspaceId: "ws_archived", status: "archived" },
  ])
  await db.collection("channels").insertMany([
    { channelId: "ch_1", userId: ME, status: "active", workspaceId: "ws_live" },
    { channelId: "ch_2", userId: ME, status: "active", workspaceId: "ws_live" },
    { channelId: "ch_3", userId: ME, status: "active", workspaceId: "ws_live" },
    { channelId: "ch_mine_closed", userId: ME, status: "closed", workspaceId: "ws_live" },
    { channelId: "ch_mine_archived_ws", userId: ME, status: "active", workspaceId: "ws_archived" },
    { channelId: "ch_other_live", userId: OTHER, status: "active", workspaceId: "ws_live" },
    { channelId: "ch_other_archived", userId: OTHER, status: "closed", workspaceId: "ws_live" },
  ])
})

const row = (requestId: string, channelId: string, over: Record<string, unknown> = {}) => ({
  messageId: `msg_${requestId}`,
  channelId,
  content: {
    type: "tool_execution",
    status: "pending_permission",
    permissionRequestId: requestId,
    permissionRequestedAt: recent(),
    toolCallId: `call_${requestId}`,
    toolName: TOOL,
    appId: APP,
    input: { requestId },
    ...over,
  },
})

/** A backend that has just started: only the database knows the requests. */
function restarted() {
  const ran: string[] = []
  const handler = {
    permissionManager: createPermissionManager({ broadcastToChannel: () => {}, db }),
    executeRestoredTool: async (_channel: string, messageId: string) => {
      ran.push(messageId)
    },
    resolvePermissionRequest: (MessageHandler.prototype as any).resolvePermissionRequest,
  }
  const always = (permission: "allow" | "forbid", userId = ME) =>
    (MessageHandler.prototype as any).applyToolPermissionToPendingRequests.call(handler, APP, TOOL, permission, userId)
  return { ran, always, permissions: handler.permissionManager, handler }
}
const settle = () => new Promise((r) => setTimeout(r, 50))
const statusOf = async (requestId: string) =>
  (await db.collection("channel_messages").findOne({ messageId: `msg_${requestId}` }))?.content?.status

describe("Allow always after a restart", () => {
  it("[PERMB-AC-5] runs the requests of conversations nobody opened, and no other tool or app", async () => {
    await db.collection("channel_messages").insertMany([
      row("a", "ch_1"),
      row("b", "ch_2"),
      row("other_tool", "ch_2", { toolName: "company-os_update-system" }),
      row("other_app", "ch_3", { appId: "app_of_another_company" }),
    ])
    const { ran, always } = restarted()
    expect(await always("allow")).toBe(2)
    await settle()
    expect(ran.sort()).toEqual(["msg_a", "msg_b"])
  })

  it("[PERMB-AC-5] does not run again the request that was just allowed", async () => {
    await db.collection("channel_messages").insertMany([row("a", "ch_1"), row("b", "ch_2")])
    const { ran, always, permissions, handler } = restarted()
    await permissions.restorePendingApprovals("ch_1")
    await handler.resolvePermissionRequest("a", true)
    expect(await always("allow")).toBe(1)
    await settle()
    expect(ran.sort()).toEqual(["msg_a", "msg_b"])
  })

  it("[PERMB-AC-5] Deny always denies them without running anything", async () => {
    await db.collection("channel_messages").insertMany([row("a", "ch_1"), row("b", "ch_2")])
    const { ran, always } = restarted()
    expect(await always("forbid")).toBe(2)
    await settle()
    expect(ran).toEqual([])
    expect(await db.collection("channel_messages").countDocuments({ "content.status": "failed" })).toBe(2)
  })
})

describe("Allow always decides only what the person may decide", () => {
  it("[PERMB-AC-6] another member's weeks-old request in an archived conversation is not run and stays pending", async () => {
    await db.collection("channel_messages").insertMany([
      row("old_send", "ch_other_archived", { permissionRequestedAt: weeksAgo() }),
      row("mine", "ch_1"),
    ])
    const { ran, always } = restarted()
    expect(await always("allow")).toBe(1)
    await settle()
    expect(ran).toEqual(["msg_mine"])
    expect(await statusOf("old_send")).toBe("pending_permission")
  })

  it("[PERMB-AC-6] the sibling of the same batch, asked live in this process, is run", async () => {
    const { ran, always, permissions } = restarted()
    const ask = permissions.createAskPermissionCallback(
      "ch_1",
      ME,
      (toolCallId?: string) => (toolCallId ? { messageId: `msg_${toolCallId}`, toolCallId, toolName: TOOL } : null),
      undefined,
      "ws_live",
    )
    const first: any = await ask(TOOL, APP, { n: 1 }, false, "tc_1")
    const sibling: any = await ask(TOOL, APP, { n: 2 }, false, "tc_2")
    expect(first.kind).toBe("requested")
    expect(sibling.kind).toBe("requested")
    expect(await always("allow")).toBe(2)
    await settle()
    expect(ran.sort()).toEqual(["msg_tc_1", "msg_tc_2"])
  })

  it("[PERMB-AC-6] the person's own recent request in another live conversation is run after a restart", async () => {
    await db.collection("channel_messages").insertMany([row("clicked", "ch_1"), row("elsewhere", "ch_3")])
    const { ran, always } = restarted()
    expect(await always("allow")).toBe(2)
    await settle()
    expect(ran.sort()).toEqual(["msg_clicked", "msg_elsewhere"])
  })

  it("[PERMB-AC-6] requests of another member, too old, in a closed conversation or an archived workspace stay pending", async () => {
    const tooOld = new Date(Date.now() - ALWAYS_DECISION_MAX_AGE_MS - 60_000).toISOString()
    await db.collection("channel_messages").insertMany([
      row("other_live", "ch_other_live"),
      row("mine_too_old", "ch_1", { permissionRequestedAt: tooOld }),
      row("mine_no_date", "ch_2", { permissionRequestedAt: undefined }),
      row("mine_closed", "ch_mine_closed"),
      row("mine_archived_ws", "ch_mine_archived_ws"),
      row("mine", "ch_3"),
    ])
    const { ran, always } = restarted()
    expect(await always("allow")).toBe(1)
    await settle()
    expect(ran).toEqual(["msg_mine"])
    for (const id of ["other_live", "mine_too_old", "mine_no_date", "mine_closed", "mine_archived_ws"]) {
      expect(await statusOf(id)).toBe("pending_permission")
    }
  })

  it("[PERMB-AC-6] an old request restored by opening its conversation is not decided either", async () => {
    await db.collection("channel_messages").insertMany([
      row("mine_old", "ch_1", { permissionRequestedAt: weeksAgo() }),
      row("mine", "ch_1"),
    ])
    const { ran, always, permissions } = restarted()
    await permissions.restorePendingApprovals("ch_1")
    expect(await always("allow")).toBe(1)
    await settle()
    expect(ran).toEqual(["msg_mine"])
    expect(await statusOf("mine_old")).toBe("pending_permission")
  })

  it("[PERMB-AC-6] a row without permissionRequestedAt is judged by its message timestamp", async () => {
    await db.collection("channel_messages").insertMany([
      { ...row("legacy_recent", "ch_1", { permissionRequestedAt: undefined }), timestamp: recent() },
      { ...row("legacy_old", "ch_2", { permissionRequestedAt: undefined }), timestamp: weeksAgo() },
    ])
    const { ran, always } = restarted()
    expect(await always("allow")).toBe(1)
    await settle()
    expect(ran).toEqual(["msg_legacy_recent"])
    expect(await statusOf("legacy_old")).toBe("pending_permission")
  })

  it("[PERMB-AC-6] a row written by the production status path is restored and decided", async () => {
    await db.collection("channel_messages").insertOne({
      messageId: "msg_live_write",
      channelId: "ch_1",
      timestamp: weeksAgo(),
      content: { type: "tool_execution", toolCallId: "call_live_write", toolName: TOOL, status: "running" },
    })
    const channelManager = {
      updateMessageContentFields: async (messageId: string, fields: Record<string, unknown>) => {
        const set: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(fields)) set[`content.${k}`] = v
        await db.collection("channel_messages").updateOne({ messageId }, { $set: set })
      },
    } as any
    const { content } = buildToolStatusContent(
      { toolCallId: "call_live_write", toolName: TOOL },
      "pending_permission",
      { toolCallId: "call_live_write", permissionRequestId: "live_write", appId: APP },
    )
    await persistToolStatusFields(channelManager, "msg_live_write", content)
    const { ran, always } = restarted()
    expect(await always("allow")).toBe(1)
    await settle()
    expect(ran).toEqual(["msg_live_write"])
  })

  it("[PERMB-AC-6] Deny always has the same scope", async () => {
    await db.collection("channel_messages").insertMany([
      row("old_send", "ch_other_archived", { permissionRequestedAt: weeksAgo() }),
      row("other_live", "ch_other_live"),
      row("mine", "ch_1"),
    ])
    const { ran, always } = restarted()
    expect(await always("forbid")).toBe(1)
    await settle()
    expect(ran).toEqual([])
    expect(await statusOf("mine")).toBe("failed")
    expect(await statusOf("old_send")).toBe("pending_permission")
    expect(await statusOf("other_live")).toBe("pending_permission")
  })
})
