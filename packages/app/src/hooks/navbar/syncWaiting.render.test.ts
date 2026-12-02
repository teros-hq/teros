import { afterEach, describe, expect, it, vi } from "vitest"
import { useChatStore } from "../../store/chatStore"
import { syncWaiting } from "./useRecentConversations"

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => ({}) }))

const waiting = (id: string) =>
  useChatStore.getState().channels[id]?.externalActionRequested ?? false

describe("syncWaiting — what waits is known from the list", () => {
  afterEach(() => useChatStore.setState({ channels: {} } as never))

  it("[ATTN-AC-6] marks a never-opened conversation that waits, with its agent, and clears one that no longer waits", () => {
    syncWaiting([
      { channelId: "ch_wait", agentId: "agent_1", externalActionRequested: true },
      { channelId: "ch_idle", agentId: "agent_1", externalActionRequested: false },
    ])
    expect(waiting("ch_wait")).toBe(true)
    expect(useChatStore.getState().channels.ch_wait?.agentId).toBe("agent_1")
    expect(useChatStore.getState().channels.ch_idle).toBeUndefined()

    syncWaiting([{ channelId: "ch_wait", agentId: "agent_1", externalActionRequested: false }])
    expect(waiting("ch_wait")).toBe(false)
  })
})
