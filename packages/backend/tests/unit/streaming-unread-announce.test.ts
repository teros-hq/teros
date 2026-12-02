/**
 * Each saved text reply announces the owner's unread count, so the sidebar count
 * grows during a long turn (CHAN-REQ-5).
 */
import { describe, expect, it } from "bun:test"
import {
  createStreamingHelpers,
  createStreamingState,
} from "../../src/handlers/message/streaming-state"

function makeHelpers() {
  const announced: string[] = []
  const saved: string[] = []
  const state = createStreamingState()
  const helpers = createStreamingHelpers(state, {
    channelManager: {
      saveMessage: async (m: { messageId: string }) => {
        saved.push(m.messageId)
      },
    } as never,
    channelId: "ch_1",
    agentId: "agent_1",
    broadcastToChannel: () => {},
    announceUnread: async (channelId: string) => {
      announced.push(channelId)
    },
  })
  return { state, helpers, announced, saved }
}

describe("streaming helpers — unread announcement", () => {
  it("[CHAN-AC-13] announces once for every saved text reply and not for an empty one", async () => {
    const { state, helpers, announced, saved } = makeHelpers()

    for (const id of ["m1", "m2"]) {
      state.currentTextMessageId = id
      state.currentTextContent = `reply ${id}`
      await helpers.completeTextMessage()
    }
    state.currentTextMessageId = "m3"
    state.currentTextContent = "   "
    await helpers.completeTextMessage()

    expect(saved).toEqual(["m1", "m2"])
    expect(announced).toEqual(["ch_1", "ch_1"])
  })
})
