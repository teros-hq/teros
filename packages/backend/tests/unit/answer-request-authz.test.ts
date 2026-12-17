import { describe, expect, it } from "bun:test"
import { FORM_TOOL_NAME, FormSpecSchema, type WsHandlerContext } from "@teros/shared"
import { createFormResponseHandler } from "../../src/handlers/domains/app/form-response"
import { createToolPermissionResponseHandler } from "../../src/handlers/domains/app/tool-permission-response"
import { MessageHandler } from "../../src/handlers/message-handler"
import { createFormManager } from "../../src/handlers/message/form-manager"
import { createPermissionManager } from "../../src/handlers/message/permission-manager"
import { ChannelManager } from "../../src/services/channel-manager"
import { InMemoryDb } from "./_in-memory-db"

const OWNER = "user_owner"
const MEMBER = "user_member"
const STRANGER = "user_stranger"
const PERSONAL = "ch_personal"
const SHARED = "ch_shared"

const SPEC = FormSpecSchema.parse({
  fields: [{ id: "name", type: "text", label: "Name", required: true }],
})

const ctx = (userId: string) => ({ userId, connectionId: "c", sessionId: "s" }) as WsHandlerContext

function setup() {
  const db = new InMemoryDb()
  db.seed("workspaces", [{ workspaceId: "work_1", ownerId: OWNER, status: "active" }])
  db.seed("workspace_members", [{ workspaceId: "work_1", userId: MEMBER, role: "write", status: "active" }])
  db.seed("channels", [
    { channelId: PERSONAL, userId: OWNER, workspaceId: "work_1", scope: "personal" },
    { channelId: SHARED, userId: OWNER, workspaceId: "work_1", scope: "shared" },
  ])
  const formManager = createFormManager({ broadcastToChannel: () => {} })
  const permissionManager = createPermissionManager({ broadcastToChannel: () => {}, db: db as any })
  const executed: string[] = []
  const messageHandler = Object.assign(Object.create(MessageHandler.prototype), {
    channelManager: new ChannelManager(db as any, {} as any),
    formManager,
    permissionManager,
    executeRestoredTool: async (_c: string, _m: string, toolCallId: string) => {
      executed.push(toolCallId)
    },
  }) as MessageHandler

  const formResponse = createFormResponseHandler((id, payload, userId) =>
    messageHandler.handleFormResponse(id, payload, userId),
  )
  const permissionResponse = createToolPermissionResponseHandler((id, granted, userId) =>
    messageHandler.handlePermissionResponse(id, granted, userId),
  )

  async function askForm(channelId: string): Promise<string> {
    const ask = formManager.createAskFormCallback(channelId, OWNER, (toolCallId) => ({
      messageId: "msg_form",
      toolCallId: toolCallId!,
      toolName: FORM_TOOL_NAME,
    }))
    const r = (await ask(SPEC, "tc_form")) as { kind: string; formRequestId: string }
    expect(r.kind).toBe("displayed")
    return r.formRequestId
  }

  async function askPermission(channelId: string): Promise<string> {
    const ask = permissionManager.createAskPermissionCallback(
      channelId,
      OWNER,
      (toolCallId?: string) => (toolCallId ? { messageId: "msg_perm", toolCallId, toolName: "x_send" } : null),
      undefined,
      "work_1",
    )
    const r = (await ask("x_send", "app_x", {}, false, "tc_perm")) as { kind: string; requestId: string }
    expect(r.kind).toBe("requested")
    return r.requestId
  }

  return { formManager, permissionManager, formResponse, permissionResponse, askForm, askPermission, executed }
}

describe("answering a form or a tool permission needs access to its conversation", () => {
  it("a stranger cannot submit someone else's form; the owner still can", async () => {
    const s = setup()
    const id = await s.askForm(PERSONAL)

    await expect(s.formResponse(ctx(STRANGER), { formRequestId: id, values: { name: "x" } })).rejects.toMatchObject({
      code: "ACCESS_DENIED",
    })
    expect(s.formManager.getPendingChannelId(id)).toBe(PERSONAL)

    expect(await s.formResponse(ctx(OWNER), { formRequestId: id, values: { name: "Ana" } })).toEqual({
      formRequestId: id,
      accepted: true,
      idempotent: false,
    })
    expect(s.formManager.getPendingChannelId(id)).toBeUndefined()
  })

  it("a workspace member cannot answer a form in another member's personal conversation", async () => {
    const s = setup()
    const id = await s.askForm(PERSONAL)

    await expect(s.formResponse(ctx(MEMBER), { formRequestId: id, dismissed: true })).rejects.toMatchObject({
      code: "ACCESS_DENIED",
    })
    expect(s.formManager.getPendingChannelId(id)).toBe(PERSONAL)
  })

  it("any member can answer a form in a shared conversation (MUW-REQ-6)", async () => {
    const s = setup()
    const id = await s.askForm(SHARED)

    expect(await s.formResponse(ctx(MEMBER), { formRequestId: id, dismissed: true })).toMatchObject({
      accepted: true,
    })
    expect(s.formManager.getPendingChannelId(id)).toBeUndefined()
  })

  it("a stranger cannot approve someone else's tool permission; the owner can", async () => {
    const s = setup()
    const id = await s.askPermission(PERSONAL)

    await expect(s.permissionResponse(ctx(STRANGER), { requestId: id, granted: true })).rejects.toMatchObject({
      code: "ACCESS_DENIED",
    })
    expect(s.permissionManager.getPendingChannelId(id)).toBe(PERSONAL)
    expect(s.executed).toEqual([])

    expect(await s.permissionResponse(ctx(OWNER), { requestId: id, granted: true })).toEqual({
      requestId: id,
      granted: true,
    })
    await Bun.sleep(0)
    expect(s.permissionManager.getPendingChannelId(id)).toBeUndefined()
    expect(s.executed).toEqual(["tc_perm"])
  })

  it("a member can approve a tool permission in a shared conversation, not in a personal one", async () => {
    const s = setup()
    const personal = await s.askPermission(PERSONAL)
    const shared = await s.askPermission(SHARED)

    await expect(s.permissionResponse(ctx(MEMBER), { requestId: personal, granted: true })).rejects.toMatchObject({
      code: "ACCESS_DENIED",
    })
    expect(s.permissionManager.getPendingChannelId(personal)).toBe(PERSONAL)

    expect(await s.permissionResponse(ctx(MEMBER), { requestId: shared, granted: false })).toEqual({
      requestId: shared,
      granted: false,
    })
    expect(s.permissionManager.getPendingChannelId(shared)).toBeUndefined()
  })
})
