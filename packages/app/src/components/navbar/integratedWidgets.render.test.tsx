/**
 * NAV-REQ-25 — integrated widgets: a pin's widget drawn without a card, under
 * the old navbar's section header (the same SecH), with a ">" that opens the full
 * window the widget summarises.
 *
 * Renders the real rail zone (ZoneList → IntegratedWidget → the window
 * definition's lazy widget) and the real "···" menu (PinMenu).
 */
import { fireEvent, render, screen, within } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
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
vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({ channel: { list: async () => ({ channels: [] }) }, on: () => {}, off: () => {} }),
}))
vi.mock("../../windows/TodoWindow/data/useProjects", () => ({
  useProjects: () => ({ projects: [{ nodeId: "tn_p1", name: "Launch" }], appId: "app_todo", reloadIfFailed: () => {} }),
}))

import { windowRegistry } from "../../services/windowRegistry"
import type { NavbarPinData, NavbarPinDisplay } from "../../services/NavbarApi"
import { useNavbarStore } from "../../store/navbarStore"
import { useTilingStore } from "../../store/tilingStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { agentsListWindowDefinition } from "../../windows/AgentsListWindow/definition"
import { conversationsWindowDefinition } from "../../windows/ConversationsWindow/definition"
import { todoWindowDefinition } from "../../windows/TodoWindow/definition"
import { SecH } from "../ui/ds"
import { AgentRows } from "./sectionRows"
import { openProps, pinIcon, windowKey } from "./pinModel"
import { PinMenu } from "./PinMenu"
import { ZoneList } from "./ZoneList"

const WS = "ws_team"

function pinOf(type: string, props: Record<string, any>, display: NavbarPinDisplay, labelKey: string): NavbarPinData {
  const window = { type, props }
  return {
    pinId: `pin_${type}_${props.view ?? "main"}`,
    workspaceId: WS,
    scope: "workspace",
    window,
    key: windowKey(type, props),
    labelKey,
    display,
    enabled: true,
    order: 0,
    factory: true,
    createdBy: { kind: "system", id: "factory" },
    createdAt: "",
    updatedAt: "",
  }
}
const agentsPin = (display: NavbarPinDisplay) => pinOf("agents", { workspaceId: WS }, display, "nav.agents")
const projectsPin = (display: NavbarPinDisplay) => pinOf("todo", { workspaceId: WS, view: "projects" }, display, "nav.projects")
const conversationsPin = (display: NavbarPinDisplay) => pinOf("conversations", { workspaceId: WS }, display, "nav.conversations")

const wrapper = ({ children }: { children: ReactNode }) => (
  <TamaguiProvider config={config} defaultTheme="dark">
    {children}
  </TamaguiProvider>
)

function mountZone(pins: NavbarPinData[], onOpen = vi.fn()) {
  return render(
    <ZoneList zone="workspace" workspaceName="Team" pins={pins} canEdit isOn={() => false} onOpen={onOpen} onMenu={() => {}} onAdd={() => {}} />,
    { wrapper },
  )
}

beforeAll(() => {
  for (const def of [agentsListWindowDefinition, conversationsWindowDefinition, todoWindowDefinition]) {
    if (!windowRegistry.has(def.type)) windowRegistry.register(def as any)
  }
})

beforeEach(() => {
  useTilingStore.setState({ openWindow: vi.fn() } as any)
  useWorkspaceStore.setState({ activeWorkspaceId: WS } as any)
  useNavbarStore.setState({
    isLoaded: true,
    agents: [{ agentId: "ag_1", name: "Bruno Díaz", role: "Research", workspaceId: WS }],
  } as any)
})

describe("NAV-REQ-25 — integrated widgets", () => {
  it("[NAV-AC-20] the \"···\" menu of a widget offers Integrated next to row, and passes the choice on to be stored", () => {
    const onDisplay = vi.fn()
    const props = { anchor: { x: 0, y: 0 }, workspaceName: "Team", canEditWorkspaceZone: true, onClose: () => {}, onOpenNewTab: () => {}, onRename: () => {}, onMove: () => {}, onUnpin: () => {} }
    const view = render(<PinMenu {...props} pin={agentsPin("widget")} onDisplay={onDisplay} />, { wrapper })
    expect(screen.getByTestId("pin-menu-display-row")).toBeTruthy()
    expect(screen.queryByTestId("pin-menu-display-widget")).toBeNull()
    expect(screen.getByTestId("pin-menu-display-integrated").textContent).toContain("nav.showIntegrated")
    fireEvent.click(screen.getByTestId("pin-menu-display-integrated"))
    expect(onDisplay).toHaveBeenCalledWith(expect.objectContaining({ pinId: "pin_agents_main" }), "integrated")
    view.unmount()

    // An integrated pin offers the other two.
    render(<PinMenu {...props} pin={agentsPin("integrated")} onDisplay={onDisplay} />, { wrapper })
    expect(screen.getByTestId("pin-menu-display-row")).toBeTruthy()
    expect(screen.getByTestId("pin-menu-display-widget")).toBeTruthy()
    expect(screen.queryByTestId("pin-menu-display-integrated")).toBeNull()
  })

  it("[NAV-AC-20] an integrated widget is drawn without a card, with the old navbar's section header and its rows flush", async () => {
    const view = mountZone([agentsPin("integrated")])
    const block = screen.getByTestId("pin-pin_agents_main")
    const body = await within(block).findByTestId("widget-agents")

    // No card: no border, background or inner padding on the block.
    const style = getComputedStyle(block)
    expect(style.borderTopWidth === "" || style.borderTopWidth === "0px").toBe(true)
    expect(style.backgroundColor === "" || style.backgroundColor === "rgba(0, 0, 0, 0)").toBe(true)
    expect(style.paddingTop === "" || style.paddingTop === "0px").toBe(true)
    // The rows sit directly in the block, as the old navbar's section draws them.
    expect(body.parentElement).toBe(block)

    // The header is the old navbar's section header: the same SecH with the section's label.
    const header = block.firstElementChild as HTMLElement
    const v1 = render(<SecH label="nav.agents" />, { wrapper })
    // Skip the providers' display: contents wrapper.
    const v1Header = v1.container.querySelector('[style*="height: 24px"]') as HTMLElement
    expect(header.getAttribute("style")).toBe(v1Header.getAttribute("style"))
    expect((header.firstElementChild as HTMLElement).outerHTML).toBe((v1Header.firstElementChild as HTMLElement).outerHTML)
    v1.unmount()

    // And the rows are the old navbar's rows.
    const rows = render(<div data-testid="v1-rows"><AgentRows agents={useNavbarStore.getState().agents} /></div>, { wrapper })
    expect(body.innerHTML).toBe(rows.getByTestId("v1-rows").innerHTML)
    rows.unmount()
    view.unmount()
  })

  it("[NAV-AC-20] a widget card stays a card; switching the stored display to integrated redraws it without one", () => {
    const view = mountZone([agentsPin("widget")])
    expect(getComputedStyle(screen.getByTestId("pin-pin_agents_main")).borderTopWidth).toBe("1px")
    expect(screen.queryByTestId("pin-open-pin_agents_main")).toBeNull()
    view.rerender(
      <ZoneList zone="workspace" workspaceName="Team" pins={[agentsPin("integrated")]} canEdit isOn={() => false} onOpen={() => {}} onMenu={() => {}} onAdd={() => {}} />,
    )
    expect(getComputedStyle(screen.getByTestId("pin-pin_agents_main")).borderTopWidth).not.toBe("1px")
    expect(screen.getByTestId("pin-open-pin_agents_main")).toBeTruthy()
  })

  it("[NAV-AC-20] the three factory widgets stored integrated (Agents, Projects, Conversations) are all drawn without a card", async () => {
    const pins = [agentsPin("integrated"), projectsPin("integrated"), conversationsPin("integrated")]
    mountZone(pins)
    await screen.findByTestId("widget-todo-projects")
    const conversations = await screen.findByTestId("widget-conversations")
    expect(conversations.parentElement).toBe(screen.getByTestId("pin-pin_conversations_main"))

    for (const pin of pins) {
      const block = screen.getByTestId(`pin-${pin.pinId}`)
      const style = getComputedStyle(block)
      // No card: no border, background or inner padding.
      expect(style.borderTopWidth === "" || style.borderTopWidth === "0px").toBe(true)
      expect(style.backgroundColor === "" || style.backgroundColor === "rgba(0, 0, 0, 0)").toBe(true)
      expect(style.paddingTop === "" || style.paddingTop === "0px").toBe(true)
      // The header is the section header with its ">", not the card's icon + label.
      const header = block.firstElementChild as HTMLElement
      expect(header.innerHTML).not.toContain(`ph-${pinIcon(pin)}`)
      expect(within(header).getByTestId(`pin-open-${pin.pinId}`)).toBeTruthy()
    }
  })

  it("[NAV-AC-21] the \">\" of each integrated widget opens its full window: Agents, Tasks on Projects, Conversations", async () => {
    const onOpen = vi.fn()
    const pins = [agentsPin("integrated"), projectsPin("integrated"), conversationsPin("integrated")]
    mountZone(pins, onOpen)
    await screen.findByTestId("widget-todo-projects")

    for (const pin of pins) {
      const open = screen.getByTestId(`pin-open-${pin.pinId}`)
      // The same "view all" caret the old navbar puts in its Conversations header.
      expect(open.innerHTML).toContain("ph-caret-right")
      fireEvent.click(open)
      expect(onOpen).toHaveBeenLastCalledWith(pin, expect.anything())
    }
    expect(onOpen).toHaveBeenCalledTimes(3)
    // What the rail opens for each pin (Navbar.openPin → openWindow(type, openProps(pin))).
    // (The windows' own deserialize adds their defaults, e.g. the conversations filter.)
    expect(pins.map((p) => [p.window.type, openProps(p)])).toMatchObject([
      ["agents", { workspaceId: WS }],
      ["todo", { workspaceId: WS, view: "projects" }],
      ["conversations", { workspaceId: WS }],
    ])
    // Nothing is created from the header: no "+" in it.
    for (const pin of pins) {
      const header = screen.getByTestId(`pin-${pin.pinId}`).firstElementChild as HTMLElement
      expect(header.innerHTML).not.toContain("ph-plus")
    }
  })
})
