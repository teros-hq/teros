/**
 * ATTN-REQ-1 / ATTN-REQ-2 — a conversation that waits for you, in the sidebar's
 * conversation rows (navbar v1's section and navbar v2's Conversations widget
 * render the same `ConversationRows`): the amber row with "needs you" and the
 * Review pill, the avatar's waiting badge, and waiting rows first.
 *
 * Renders the real rows over the real chat, tiling and workspace stores.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: { defaultValue?: string; count?: number }) =>
        o?.defaultValue ?? (o?.count !== undefined ? `${key}:${o.count}` : key),
    }),
  }
})
vi.mock("../../contexts/VoiceSessionContext", () => ({
  useVoiceSession: () => ({ channelId: null, presence: "off" }),
}))

import type { RecentConversation } from "../../hooks/navbar/useRecentConversations"
import { useChatStore } from "../../store/chatStore"
import { useTilingStore } from "../../store/tilingStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { ConversationRows } from "./sectionRows"

const openWindow = vi.fn()
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

const rows: RecentConversation[] = [
  {
    channelId: "ch_a",
    title: "Roadmap",
    agentId: "ag_1",
    agentName: "Bruno",
    lastMessageAt: minutesAgo(5),
    unreadCount: 0,
  },
  {
    channelId: "ch_b",
    title: "Invoices",
    agentId: "ag_2",
    agentName: "Carla",
    lastMessageAt: minutesAgo(30),
    unreadCount: 0,
  },
  {
    channelId: "ch_c",
    title: "Memory setup",
    agentId: "ag_1",
    agentName: "Bruno",
    lastMessageAt: minutesAgo(90),
    unreadCount: 3,
  },
]

function setWaiting(waiting: Record<string, boolean>) {
  const channels: Record<string, any> = {}
  for (const [channelId, externalActionRequested] of Object.entries(waiting)) {
    channels[channelId] = { channelId, agentId: "ag_1", isTyping: false, externalActionRequested }
  }
  act(() => useChatStore.setState({ channels } as any))
}

function mount(theme: "light" | "dark") {
  return render(
    <div data-testid="rows">
      <ConversationRows conversations={rows} totals={{ active: 3, inactive: 0, archived: 0 }} />
    </div>,
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <TamaguiProvider config={config} defaultTheme={theme}>
          {children}
        </TamaguiProvider>
      ),
    },
  )
}

const order = () =>
  within(screen.getByTestId("rows"))
    .getAllByTestId(/^nav-conversation-/)
    .map((n) => n.getAttribute("data-testid"))

beforeEach(() => {
  openWindow.mockReset()
  useTilingStore.setState({ openWindow } as any)
  useWorkspaceStore.setState({ activeWorkspaceId: "ws_team" } as any)
  useChatStore.setState({ channels: {} } as any)
})

describe("ConversationRows — a conversation that waits for you", () => {
  it("[ATTN-AC-1] light: the waiting row is the amber 100 wash with 'needs you' and the Review pill, and no time or count", () => {
    setWaiting({ ch_c: true })
    const view = mount("light")
    const row = screen.getByTestId("nav-conversation-ch_c")
    expect(getComputedStyle(row).backgroundColor).toBe("rgb(254, 243, 199)")
    expect(within(row).getByText("agentState.needsYou")).toBeTruthy()
    expect(getComputedStyle(within(row).getByText("agentState.needsYou")).color).toBe(
      "rgb(184, 119, 8)",
    )
    const pill = within(row).getByTestId("nav-review-ch_c")
    expect(pill.textContent).toBe("attention.review")
    expect(getComputedStyle(pill).backgroundColor).toBe("rgb(245, 158, 11)")
    // Neither its time ("1 h") nor its unread count (3) while it waits.
    expect(row.textContent).not.toContain("3")
    expect(row.textContent).not.toMatch(/\d+ ?(min|h)/)

    // A row that does not wait keeps its time and has no pill nor note.
    const other = screen.getByTestId("nav-conversation-ch_a")
    expect(other.textContent).toContain("5 min")
    expect(within(other).queryByTestId("nav-review-ch_a")).toBeNull()
    expect(within(other).queryByText("agentState.needsYou")).toBeNull()

    // One pressable: the row opens the conversation; the pill is not a button.
    expect(within(row).queryAllByRole("button")).toHaveLength(0)
    fireEvent.click(pill)
    expect(openWindow).toHaveBeenCalledWith("chat", { channelId: "ch_c" }, false)
    view.unmount()
  })

  it("[ATTN-AC-1] dark: the waiting row is amber 300 veiled at 0.10 with the 0.28 inset edge, the word in #F5B544", () => {
    setWaiting({ ch_c: true })
    const view = mount("dark")
    const row = screen.getByTestId("nav-conversation-ch_c")
    const style = getComputedStyle(row)
    expect(style.backgroundColor).toBe("rgba(245, 158, 11, 0.1)")
    expect(style.boxShadow.replace(/\s+/g, "")).toContain("inset0001pxrgba(245,158,11,0.28)")
    expect(getComputedStyle(within(row).getByText("agentState.needsYou")).color).toBe(
      "rgb(245, 181, 68)",
    )
    view.unmount()
  })

  it("[ATTN-AC-2] the waiting row's avatar carries the breathing amber pause badge; the others have none", () => {
    setWaiting({ ch_c: true, ch_a: false })
    const view = mount("light")
    const badge = within(screen.getByTestId("nav-conversation-ch_c")).getByTestId(
      "avatar-waiting-badge",
    )
    expect(getComputedStyle(badge).backgroundColor).toBe("rgb(245, 158, 11)")
    expect(badge.getAttribute("data-fx")).toBe("breathe")
    // The pause: two bars.
    expect(badge.children).toHaveLength(2)
    expect(
      within(screen.getByTestId("nav-conversation-ch_a")).queryByTestId("avatar-waiting-badge"),
    ).toBeNull()
    expect(
      within(screen.getByTestId("nav-conversation-ch_b")).queryByTestId("avatar-waiting-badge"),
    ).toBeNull()
    view.unmount()
  })

  it("[ATTN-AC-3] waiting rows come first, and go back to their place when they stop waiting", () => {
    const view = mount("light")
    expect(order()).toEqual([
      "nav-conversation-ch_a",
      "nav-conversation-ch_b",
      "nav-conversation-ch_c",
    ])
    setWaiting({ ch_c: true })
    expect(order()).toEqual([
      "nav-conversation-ch_c",
      "nav-conversation-ch_a",
      "nav-conversation-ch_b",
    ])
    setWaiting({ ch_c: true, ch_b: true })
    expect(order()).toEqual([
      "nav-conversation-ch_b",
      "nav-conversation-ch_c",
      "nav-conversation-ch_a",
    ])
    setWaiting({ ch_c: false, ch_b: false })
    expect(order()).toEqual([
      "nav-conversation-ch_a",
      "nav-conversation-ch_b",
      "nav-conversation-ch_c",
    ])
    expect(screen.queryByTestId("avatar-waiting-badge")).toBeNull()
    view.unmount()
  })
})
