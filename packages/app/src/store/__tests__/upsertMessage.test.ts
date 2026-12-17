/** A conversation that is opened again shows what the server says now. */
import { afterEach, describe, expect, it } from "bun:test"
import { type Message, useChatStore } from "../chatStore"

const reset = () => useChatStore.setState({ messages: {}, channelMessages: {}, channels: {} })
afterEach(reset)

const ASKED = JSON.stringify({ status: "permission_requested", permissionRequestId: "perm_1" })
const tool = (content: object): Message => ({
  id: "msg_1",
  channelId: "ch_x",
  sender: "agent",
  timestamp: new Date(1000),
  isStreaming: false,
  content: { type: "tool_execution", toolCallId: "tc_1", toolName: "x_do", status: "completed", ...content } as Message["content"],
})
const output = () => (useChatStore.getState().messages.msg_1.content as { output?: string }).output

describe("upsertMessage with a tool", () => {
  it("[WAIT-AC-12] takes the result of a permission that was granted in another place", () => {
    const { upsertMessage } = useChatStore.getState()
    upsertMessage(tool({ output: ASKED }), true)
    upsertMessage(tool({ output: "done" }), true)
    expect(output()).toBe("done")
  })

  it("keeps the same object when nothing has changed", () => {
    const { upsertMessage } = useChatStore.getState()
    upsertMessage(tool({ output: "done" }), true)
    const before = useChatStore.getState().messages.msg_1
    upsertMessage(tool({ output: "done", permissionRequestId: null }), true)
    expect(useChatStore.getState().messages.msg_1).toBe(before)
  })
})
