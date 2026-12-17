import { act, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { useRecentConversations } from "./useRecentConversations"

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => client }))
const client = vi.hoisted(() => ({ on: () => {}, off: () => {} }))

const row = (unread: Record<string, unknown>) => ({
  channelId: "ch_1",
  title: "Postiz",
  lastMessageAt: "2026-12-01T17:06:00.000Z",
  workspaceId: "work_1",
  headless: false,
  originChannelId: null,
  ...unread,
})

describe("useRecentConversations — the sidebar shows the server's unread count", () => {
  afterEach(() => useWorkspaceStore.setState({ activeWorkspaceId: null } as never))

  it("[CHAN-AC-13] shows each count the server announces, and 0 when it announces 0", () => {
    useWorkspaceStore.setState({ activeWorkspaceId: "work_1" } as never)
    const { result } = renderHook(() => useRecentConversations())
    const unreadOf = () =>
      result.current.recentConversations.find((c) => c.channelId === "ch_1")?.unreadCount

    for (const n of [1, 2, 3]) {
      act(() =>
        result.current.handleConversationChange(
          "updated",
          row({ hasUnread: true, unreadCount: n }),
        ),
      )
      expect(unreadOf()).toBe(n)
    }
    act(() =>
      result.current.handleConversationChange("updated", row({ hasUnread: false, unreadCount: 0 })),
    )
    expect(unreadOf()).toBe(0)
  })
})
