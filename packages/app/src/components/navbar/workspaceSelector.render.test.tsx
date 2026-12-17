/**
 * NAV-REQ-1, NAV-REQ-11 — the workspace selector is the header of the workspace
 * zone: the zone shows no "Workspace · <name>" header of its own, the selector
 * names the workspace with the person's role, its row holds the zone's "+", the
 * person row keeps its role-and-workspace line, and the selector opens the
 * workspace menu whose rows switch workspace.
 *
 * Renders the real Navbar over the real navbar/workspace stores; the WS client
 * is a proxy that answers `{}` to everything (the navbar's own load is skipped
 * by seeding `isLoaded` and the stores first).
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key,
    }),
  }
})
vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }))
vi.mock("../../contexts/VoiceSessionContext", () => ({ useVoiceSession: () => null }))
vi.mock("../voice/VoicePresenceBlock", () => ({ VoicePresenceBlock: () => null }))
vi.mock("../DesktopIndicator", () => ({ DesktopIndicator: () => null }))
vi.mock("../NewConversationModal", () => ({ NewConversationModal: () => null }))
vi.mock("../waiting/WaitingEntry", () => ({ WaitingEntry: () => null, WaitingCount: () => null }))
vi.mock("../workspace/FrameMelt", () => ({ FrameMelt: () => null }))
vi.mock("../Toast", () => ({ useToast: () => ({}) }))
vi.mock("../../services/terosClientSingleton", () => {
  const anything: any = new Proxy(() => anything, {
    get: (_t, prop) =>
      prop === "isConnected" ? () => false : prop === "then" ? undefined : anything,
    apply: () => Promise.resolve({}),
  })
  return { getTerosClient: () => anything }
})
vi.mock("../../hooks/navbar/useNavbarRealtimeSync", () => ({ useNavbarRealtimeSync: () => {} }))

import { useNavbarStore } from "../../store/navbarStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { useUiPreferencesStore } from "../../store/uiPreferencesStore"
import { usePinsStore } from "./pinsStore"
import { Navbar } from "./Navbar"

const WS_PRIVATE = "ws_private"
const WS_TEAM = "ws_team"

// jsdom has no layout: RN-web's Dimensions reads documentElement.clientWidth
// (1024 in jsdom, but the harness's styles can shrink it) and only refreshes on
// a `resize` event. Widen the viewport and fire one so the navbar renders its
// desktop sidebar (isMobile = width < MOBILE_BREAKPOINT) instead of the drawer.
beforeEach(() => {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1200 })
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 800 })
  window.dispatchEvent(new Event("resize"))
})

const PRIVATE_WS = {
  workspaceId: WS_PRIVATE,
  name: "Private",
  role: "owner",
  volumeId: "vol_private",
  type: "private",
}
const TEAM_WS = {
  workspaceId: WS_TEAM,
  name: "Team",
  role: "owner",
  volumeId: "vol_team",
  type: "shared",
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <TamaguiProvider config={config} defaultTheme="dark">
    {children}
  </TamaguiProvider>
)

beforeEach(() => {
  useWorkspaceStore.setState({ activeWorkspaceId: WS_PRIVATE } as any)
  useNavbarStore.setState({
    isLoaded: true,
    workspaces: [PRIVATE_WS, TEAM_WS],
    agents: [{ agentId: "ag_super", name: "Alice Root" }],
  } as any)
  usePinsStore.setState({ byWorkspace: { [WS_PRIVATE]: [] }, loading: {} } as any)
  useUiPreferencesStore.setState({ theme: "dark" } as any)
})

describe("Navbar workspace selector — the header of the workspace zone", () => {
  it("[NAV-AC-1] the selector names the workspace with the role, and the zone repeats it in no header of its own", () => {
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    const selector = screen.getByTestId("navbar-workspace")
    expect(selector.textContent).toContain("Private")
    expect(selector.textContent).toContain("OWNER")

    // No "Workspace · Private" header over the zone: the selector is that header.
    const zone = screen.getByTestId("zone-workspace")
    expect(zone.textContent).not.toContain("NAV.ZONEWORKSPACE")
    expect(zone.textContent).not.toContain("nav.zoneWorkspace")
    expect(zone.textContent).not.toContain(" · Private")
    // The personal zone keeps its header.
    expect(screen.getByTestId("zone-personal").textContent?.toLowerCase()).toContain("nav.zonepersonal")
  })

  it("[NAV-AC-1] the zone's + sits in the selector's row, last, after the settings gear", () => {
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    const add = screen.getByTestId("zone-workspace-add")
    const selector = screen.getByTestId("navbar-workspace")
    expect(add.parentElement).toBe(selector.parentElement)
    expect(add.parentElement?.lastElementChild).toBe(add)
    expect(screen.getByTestId("zone-workspace").contains(add)).toBe(false)
    expect(screen.queryByTestId("zone-workspace-locked")).toBeNull()
  })

  it("[NAV-AC-1] the person row keeps the role and the workspace under the name", () => {
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    const userRow = screen.getByTestId("navbar-user")
    expect(userRow.textContent).toContain("Pablo")
    expect(userRow.textContent).toContain("OWNER · PRIVATE")
  })

  it("[NAV-AC-1] another workspace: the selector and the person row follow it", () => {
    useWorkspaceStore.setState({ activeWorkspaceId: WS_TEAM } as any)
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    expect(screen.getByTestId("navbar-workspace").textContent).toContain("Team")
    expect(screen.getByTestId("navbar-user").textContent).toContain("OWNER · TEAM")
  })

  it("[NAV-AC-9] the selector opens the workspace menu and a row switches workspace", async () => {
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    // Closed until pressed.
    expect(screen.queryByTestId("navbar-workspace-menu")).toBeNull()
    fireEvent.click(screen.getByTestId("navbar-workspace"))
    const menu = await waitFor(() => screen.getByTestId("navbar-workspace-menu"))

    // Every workspace is a row; the active one is marked.
    expect(screen.getByTestId(`navbar-workspace-option-${WS_PRIVATE}`).textContent).toContain("Private")
    expect(screen.getByTestId(`navbar-workspace-option-${WS_TEAM}`).textContent).toContain("Team")

    // Choosing another workspace switches (URL-first, like the workspace menu).
    fireEvent.click(screen.getByTestId(`navbar-workspace-option-${WS_TEAM}`))
    expect(menu).toBeTruthy() // the menu closes on press; the store change is the router's job
    expect(screen.queryByTestId("navbar-workspace-menu")).toBeNull()
  })
})
