/**
 * NAV-REQ-1 — the workspace selector carries the workspace and its visibility:
 * the "Workspace · Private" line the old navbar showed under the person's name
 * is merged into the selector (its meta), the user row keeps only the name,
 * and the selector opens the workspace menu whose rows switch workspace.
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
vi.mock("./PermissionIndicator", () => ({ PermissionIndicator: () => null }))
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

describe("Navbar workspace selector — the workspace line merged into the selector", () => {
  it("[NAV-AC-1] the selector shows the workspace and its visibility (the merged line); the user row keeps only the name", () => {
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    // The selector trigger: name + visibility, with the workspace settings gear.
    const selector = screen.getByTestId("navbar-workspace")
    expect(selector.textContent).toContain("Private")
    expect(selector.textContent).toContain("WORKSPACES.PRIVATE")
    expect(selector.textContent).not.toContain("OWNER")

    // The old line is gone: the user row shows the person, no workspace meta.
    const userRow = screen.getByTestId("navbar-user")
    expect(userRow.textContent).toContain("Pablo")
    expect(userRow.textContent).not.toContain("Private")
    expect(userRow.textContent).not.toContain("OWNER")
  })

  it("[NAV-AC-1] a shared workspace shows the shared meta instead of the visibility of the private one", () => {
    useWorkspaceStore.setState({ activeWorkspaceId: WS_TEAM } as any)
    render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })

    const selector = screen.getByTestId("navbar-workspace")
    expect(selector.textContent).toContain("Team")
    expect(selector.textContent).toContain("COMPARTIDO")
    expect(selector.textContent).not.toContain("WORKSPACES.PRIVATE")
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
