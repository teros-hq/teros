import { renderHook } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { type ReadClient, useMarkConversationReadWhileShown } from "./useMarkShownConversationRead"

function fakeClient() {
  const handlers = new Map<string, Set<(data: any) => void>>()
  const markRead = vi.fn(async (_channelId: string) => ({}))
  const client: ReadClient = {
    on: (event, handler) => {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event)!.add(handler)
    },
    off: (event, handler) => handlers.get(event)?.delete(handler),
    channel: { markRead },
  }
  const emit = (event: string, data: unknown) => {
    for (const handler of handlers.get(event) ?? []) handler(data)
  }
  return { client, markRead, emit }
}

describe("useMarkConversationReadWhileShown — a conversation that is shown is read on the server", () => {
  it("[CHAN-AC-11] marks the conversation read when it is shown on a visible page", () => {
    const { client, markRead } = fakeClient()
    renderHook(() => useMarkConversationReadWhileShown("ch_1", true, client))
    expect(markRead).toHaveBeenCalledWith("ch_1")
  })

  it("[CHAN-AC-11] marks read a reply that arrives while it stays shown, and ignores other conversations", () => {
    const { client, markRead, emit } = fakeClient()
    renderHook(() => useMarkConversationReadWhileShown("ch_1", true, client))
    markRead.mockClear()
    emit("channel_status", { channelId: "ch_1", hasUnread: true })
    emit("channel_status", { channelId: "ch_2", hasUnread: true })
    emit("channel_status", { channelId: "ch_1", title: "renamed" })
    expect(markRead.mock.calls).toEqual([["ch_1"]])
  })

  it("[CHAN-AC-11] marks nothing while the page is hidden or another window is focused, and marks read when shown again", () => {
    const { client, markRead, emit } = fakeClient()
    const { rerender } = renderHook(
      ({ channelId, visible }: { channelId: string | null; visible: boolean }) =>
        useMarkConversationReadWhileShown(channelId, visible, client),
      { initialProps: { channelId: "ch_1" as string | null, visible: false } },
    )
    emit("channel_status", { channelId: "ch_1", hasUnread: true })
    rerender({ channelId: null, visible: true })
    emit("channel_status", { channelId: "ch_1", hasUnread: true })
    expect(markRead).not.toHaveBeenCalled()

    rerender({ channelId: "ch_1", visible: true })
    expect(markRead.mock.calls).toEqual([["ch_1"]])
  })
})
