/**
 * NAV-REQ-22 — the navbar rebuilds the old navbar's live sections with widgets: an
 * anchored Agents, Conversations or Tasks (Projects view) window shown as a
 * widget lists what the v1 section lists, with the v1 rows and press actions.
 *
 * Renders the real rail zone (ZoneList → WidgetCard → the window definition's
 * lazy widget) over the real navbar, tiling and workspace stores; the WS
 * client is a fake that serves `channel.list` and emits `channel_list_status`.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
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

type Handler = (data: any) => void
const hoisted = vi.hoisted(() => ({
  channels: [] as any[],
  handlers: new Map<string, Set<(data: any) => void>>(),
  projects: [] as Array<{ nodeId: string; name: string; archived?: boolean }>,
  openTasks: vi.fn(),
}))
vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({
    channel: { list: async () => ({ channels: hoisted.channels }) },
    on: (event: string, h: Handler) => {
      if (!hoisted.handlers.has(event)) hoisted.handlers.set(event, new Set())
      hoisted.handlers.get(event)!.add(h)
    },
    off: (event: string, h: Handler) => hoisted.handlers.get(event)?.delete(h),
  }),
}))
vi.mock("../../windows/TodoWindow/data/useProjects", () => ({
  useProjects: () => ({ projects: hoisted.projects, appId: "app_todo", reloadIfFailed: () => {} }),
}))
vi.mock("../../windows/TodoWindow/scope/openTasks", () => ({ openTasks: hoisted.openTasks }))

import { windowRegistry } from "../../services/windowRegistry"
import type { NavbarPinData } from "../../services/NavbarApi"
import { useNavbarStore } from "../../store/navbarStore"
import { useTilingStore } from "../../store/tilingStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { agentsListWindowDefinition } from "../../windows/AgentsListWindow/definition"
import { conversationsWindowDefinition } from "../../windows/ConversationsWindow/definition"
import { todoWindowDefinition } from "../../windows/TodoWindow/definition"
import { AgentRows, ConversationRows, ProjectRows } from "./sectionRows"
import { windowKey } from "./pinModel"
import { ZoneList } from "./ZoneList"

const WS = "ws_team"

function widgetPin(type: string, props: Record<string, any>): NavbarPinData {
  const window = { type, props }
  return {
    pinId: `pin_${type}`,
    workspaceId: WS,
    scope: "workspace",
    window,
    key: windowKey(type, props),
    display: "widget",
    enabled: true,
    order: 0,
    factory: false,
    createdBy: { kind: "user", id: "u" },
    createdAt: "",
    updatedAt: "",
  }
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <TamaguiProvider config={config} defaultTheme="dark">
    {children}
  </TamaguiProvider>
)

function mountZone(pin: NavbarPinData) {
  return render(
    <ZoneList
      zone="workspace"
      workspaceName="Team"
      pins={[pin]}
      canEdit
      isOn={() => false}
      onOpen={() => {}}
      onMenu={() => {}}
      onAdd={() => {}}
    />,
    { wrapper },
  )
}

/** The rows a widget body renders, without React's generated ids. */
function rowsHtml(el: HTMLElement): string {
  return el.innerHTML
}

const emit = (event: string, data: any) => act(() => hoisted.handlers.get(event)?.forEach((h) => h(data)))

const openWindow = vi.fn()
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

beforeAll(() => {
  for (const def of [agentsListWindowDefinition, conversationsWindowDefinition, todoWindowDefinition]) {
    if (!windowRegistry.has(def.type)) windowRegistry.register(def as any)
  }
})

beforeEach(() => {
  hoisted.handlers.clear()
  hoisted.openTasks.mockReset()
  openWindow.mockReset()
  useTilingStore.setState({ openWindow } as any)
  useWorkspaceStore.setState({ activeWorkspaceId: WS } as any)
  useNavbarStore.setState({
    isLoaded: true,
    agents: [
      { agentId: "ag_super", name: "Alice Root" },
      { agentId: "ag_1", name: "Bruno Díaz", role: "Research", workspaceId: WS },
      { agentId: "ag_2", name: "Carla Ruiz", role: "Ops", workspaceId: WS },
      { agentId: "ag_other", name: "Otto Other", role: "Elsewhere", workspaceId: "ws_other" },
    ],
  } as any)
})

afterEach(() => {
  hoisted.channels = []
  hoisted.projects = []
})

describe("NAV-REQ-22 — widgets that rebuild the old navbar's live sections", () => {
  it("[NAV-AC-14] the Agents widget lists the workspace's agents with the old navbar's rows, live, and a press opens the agent", async () => {
    const view = mountZone(widgetPin("agents", { workspaceId: WS }))
    const body = await screen.findByTestId("widget-agents")

    // The workspace's agents, in store order — not the superagent, not another workspace's.
    expect(within(body).getByTestId("nav-agent-ag_1").textContent).toContain("Bruno")
    expect(within(body).getByTestId("nav-agent-ag_1").textContent).toContain("Research")
    expect(within(body).getByTestId("nav-agent-ag_2").textContent).toContain("Carla")
    expect(within(body).queryByTestId("nav-agent-ag_super")).toBeNull()
    expect(within(body).queryByTestId("nav-agent-ag_other")).toBeNull()
    const ids = within(body).getAllByTestId(/^nav-agent-/).map((n) => n.getAttribute("data-testid"))
    expect(ids).toEqual(["nav-agent-ag_1", "nav-agent-ag_2"])

    // The same rows the old navbar's Agents section renders (the same component).
    const v1 = render(<div data-testid="v1-rows"><AgentRows agents={useNavbarStore.getState().agents.filter((a) => a.workspaceId === WS)} /></div>, { wrapper })
    expect(rowsHtml(body)).toBe(rowsHtml(v1.getByTestId("v1-rows")))
    v1.unmount()

    // An agent created elsewhere (the realtime sync adds it to the store) appears without reloading.
    act(() => useNavbarStore.getState().addAgent({ agentId: "ag_3", name: "Dora Vega", role: "Design", workspaceId: WS }))
    expect(within(body).getByTestId("nav-agent-ag_3").textContent).toContain("Dora")

    // A press does what the old navbar does: opens the agent window in the active workspace.
    fireEvent.click(within(body).getByTestId("nav-agent-ag_2"))
    expect(openWindow).toHaveBeenCalledWith("agent", { agentId: "ag_2", workspaceId: WS }, false)
    view.unmount()
  })

  it("[NAV-AC-15] the Conversations widget lists the conversations as the old navbar does and a new message moves its conversation", async () => {
    hoisted.channels = [
      { channelId: "ch_a", agentId: "ag_1", workspaceId: WS, metadata: { name: "Roadmap" }, lastMessageAt: minutesAgo(5) },
      { channelId: "ch_b", agentId: "ag_2", workspaceId: WS, metadata: { name: "Invoices" }, lastMessageAt: minutesAgo(30) },
      { channelId: "ch_old", agentId: "ag_2", workspaceId: WS, metadata: { name: "Old one" }, lastMessageAt: minutesAgo(60 * 24 * 3) },
      { channelId: "ch_closed", agentId: "ag_1", workspaceId: WS, status: "closed", lastMessageAt: minutesAgo(60) },
      { channelId: "ch_sub", agentId: "ag_1", workspaceId: WS, originChannelId: "ch_a", lastMessageAt: minutesAgo(1) },
    ]
    const view = mountZone(widgetPin("conversations", { workspaceId: WS, filter: "active" }))
    const body = await screen.findByTestId("widget-conversations")
    await waitFor(() => expect(within(body).getAllByTestId(/^nav-conversation-/)).toHaveLength(3))

    const order = () => within(body).getAllByTestId(/^nav-conversation-/).map((n) => n.getAttribute("data-testid"))
    // Active first, then inactive; sub-conversations and archived ones are not rows.
    expect(order()).toEqual(["nav-conversation-ch_a", "nav-conversation-ch_b", "nav-conversation-ch_old"])
    expect(within(body).getByTestId("nav-conversation-ch_a").textContent).toContain("Roadmap")
    expect(within(body).getByTestId("nav-conversation-ch_a").textContent).toContain("5 min")
    // The group rows of the old navbar: Inactive (1) and Archived (1).
    expect(body.textContent).toContain("nav.inactive")
    expect(body.textContent).toContain("nav.archived")

    // The same rows the old navbar's Conversations section renders (the same component).
    const v1 = render(<div data-testid="v1-rows"><ConversationRows
        conversations={[
          { channelId: "ch_a", title: "Roadmap", agentId: "ag_1", agentName: "Bruno Díaz", lastMessageAt: hoisted.channels[0].lastMessageAt },
          { channelId: "ch_b", title: "Invoices", agentId: "ag_2", agentName: "Carla Ruiz", lastMessageAt: hoisted.channels[1].lastMessageAt },
          { channelId: "ch_old", title: "Old one", agentId: "ag_2", agentName: "Carla Ruiz", lastMessageAt: hoisted.channels[2].lastMessageAt },
        ]}
        totals={{ active: 2, inactive: 1, archived: 1 }}
      /></div>, { wrapper })
    expect(rowsHtml(body)).toBe(rowsHtml(v1.getByTestId("v1-rows")))
    v1.unmount()

    // A new message in "Invoices" moves it to the top, as in the old navbar.
    emit("channel_list_status", {
      action: "updated",
      channel: { channelId: "ch_b", agentId: "ag_2", workspaceId: WS, title: "Invoices", lastMessageAt: new Date().toISOString() },
    })
    expect(order()).toEqual(["nav-conversation-ch_b", "nav-conversation-ch_a", "nav-conversation-ch_old"])

    // A press opens the conversation, as in the old navbar.
    fireEvent.click(within(body).getByTestId("nav-conversation-ch_a"))
    expect(openWindow).toHaveBeenCalledWith("chat", { channelId: "ch_a" }, false)
    view.unmount()
  })

  it("[NAV-AC-16] the Tasks widget on the Projects view lists the projects and a press opens the Tasks window on that project", async () => {
    hoisted.projects = [
      { nodeId: "tn_p1", name: "Launch" },
      { nodeId: "tn_p2", name: "Archive me", archived: true },
      { nodeId: "tn_p3", name: "Hiring" },
    ]
    const view = mountZone(widgetPin("todo", { workspaceId: WS, view: "projects" }))
    const body = await screen.findByTestId("widget-todo-projects")

    // The workspace's projects that are not archived, as the old navbar's Projects section lists them.
    const ids = within(body).getAllByTestId(/^nav-project-/).map((n) => n.getAttribute("data-testid"))
    expect(ids).toEqual(["nav-project-tn_p1", "nav-project-tn_p3"])
    const v1 = render(<div data-testid="v1-rows"><ProjectRows workspaceId={WS} projects={[{ projectId: "tn_p1", name: "Launch" }, { projectId: "tn_p3", name: "Hiring" }]} /></div>, { wrapper })
    expect(rowsHtml(body)).toBe(rowsHtml(v1.getByTestId("v1-rows")))
    v1.unmount()

    // A press opens the Tasks window on that project (TASKW-REQ-12), as the old navbar does.
    fireEvent.click(within(body).getByTestId("nav-project-tn_p3"))
    expect(hoisted.openTasks).toHaveBeenCalledWith(WS, { scopeId: "tn_p3" }, { inNewTab: false })
    view.unmount()
  })

  it("[NAV-AC-16] a pressed widget row opens its own target, not the anchored window", async () => {
    hoisted.projects = [{ nodeId: "tn_p1", name: "Launch" }]
    const onOpen = vi.fn()
    const pin = widgetPin("todo", { workspaceId: WS, view: "projects" })
    render(
      <ZoneList zone="workspace" workspaceName="Team" pins={[pin]} canEdit isOn={() => false} onOpen={onOpen} onMenu={() => {}} onAdd={() => {}} />,
      { wrapper },
    )
    const body = await screen.findByTestId("widget-todo-projects")
    fireEvent.click(within(body).getByTestId("nav-project-tn_p1"))
    expect(hoisted.openTasks).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    // The card is not a <button>, so the rows' buttons are not nested in one.
    expect(screen.getByTestId(`pin-${pin.pinId}`).tagName).not.toBe("BUTTON")
  })
})
