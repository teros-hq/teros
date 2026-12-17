/** The navbar in Focus: the same frame and pieces, with the simple content (FOCUS-REQ-3, FOCUS-REQ-9). */
import { fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, expect, it, vi } from "vitest"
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
vi.mock("../DesktopIndicator", () => ({ DesktopIndicator: () => <span data-testid="desktops" /> }))
vi.mock("../NewConversationModal", () => ({ NewConversationModal: () => null }))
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

const h = vi.hoisted(() => ({ waiting: 0, mode: vi.fn(), opened: [] as [string, any][] }))
vi.mock("../waiting/useWaiting", () => ({ useWaiting: () => ({ rows: Array(h.waiting).fill({}) }), useWaitingCounts: () => ({}) }))
vi.mock("../../windows/ConversationsWindow/ConversationsWidget", () => ({ ConversationsWidget: () => <span data-testid="focus-recent" /> }))
vi.mock("./useInterfaceMode", () => ({ useInterfaceMode: () => h.mode }))

import { useNavbarStore } from "../../store/navbarStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { useUiPreferencesStore } from "../../store/uiPreferencesStore"
import { usePinsStore } from "../navbar/pinsStore"
import { Navbar } from "../navbar/Navbar"
import { useTilingStore } from "../../store/tilingStore"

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

beforeEach(() => {
  h.waiting = 0
  h.mode.mockReset()
  h.opened.length = 0
  useNavbarStore.setState({ isExpanded: true, isHidden: false })
  useTilingStore.setState({
    shell: "focus",
    openWindow: ((type: string, props: any) => {
      h.opened.push([type, props])
      return "w"
    }) as any,
  })
})

const show = () => render(<Navbar userName="Pablo" userRole="owner">{null}</Navbar>, { wrapper })
const ids = () =>
  Array.from(screen.getByTestId("navbar").querySelectorAll("[data-testid]"))
    .map((el) => el.getAttribute("data-testid")!)
    .filter((id) => /^(focus-|zone-|navbar-waiting|navbar-workspace$|navbar-user$|desktops)/.test(id))
const CONTENT = [
  "focus-ask",
  "navbar-workspace",
  "focus-nav",
  "focus-nav-home",
  "navbar-waiting",
  "focus-nav-todo",
  "focus-nav-agents",
  "focus-nav-apps",
  "focus-recent",
  "navbar-user",
]

it("[FOCUS-AC-10] the navbar holds the simple content in order, with no pins and no desktops", () => {
  show()
  expect(ids()).toEqual(CONTENT)
})

it("[FOCUS-AC-10] one workspace needs no selector, and the count appears only when something waits", () => {
  useNavbarStore.setState({ workspaces: [PRIVATE_WS] } as any)
  h.waiting = 2
  show()
  expect(ids()).toEqual(CONTENT.flatMap((id) => (id === "navbar-workspace" ? [] : id === "navbar-waiting" ? [id, "navbar-waiting-count"] : [id])))
  expect(screen.getByTestId("navbar-waiting-count").textContent).toBe("2")
})

it("[FOCUS-AC-10] the entries open their places in the active workspace", () => {
  show()
  for (const id of ["focus-ask", "navbar-waiting", "focus-nav-todo", "focus-nav-apps"]) fireEvent.click(screen.getByTestId(id))
  expect(h.opened.map(([type]) => type)).toEqual(["home", "waiting", "todo", "apps"])
  expect(h.opened.every(([, props]) => props.workspaceId === WS_PRIVATE)).toBe(true)
})

it("[FOCUS-AC-10] narrow, it is the navbar's rail with the same places", () => {
  useNavbarStore.setState({ isExpanded: false })
  show()
  expect(screen.getByTestId("navbar-rail")).toBeTruthy()
  expect(screen.getByTestId("focus-nav-rail").querySelectorAll("[data-testid^=focus-nav-], [data-testid=navbar-waiting-rail]")).toHaveLength(5)
  expect(screen.queryByTestId("desktops")).toBeNull()
})

it("[FOCUS-AC-7] the person's menu goes to Advanced", () => {
  show()
  fireEvent.click(screen.getByTestId("navbar-user"))
  fireEvent.click(screen.getByTestId("user-menu-mode"))
  expect(h.mode).toHaveBeenCalledWith("advanced")
})

it("[FOCUS-AC-10] Advanced keeps its pins, its desktops and nothing of Focus", () => {
  useTilingStore.setState({ shell: "advanced" })
  show()
  expect(ids()).toEqual(["navbar-workspace", "zone-workspace-add", "navbar-waiting", "zone-workspace", "zone-personal", "zone-personal-add", "desktops", "navbar-user"])
})

it("[FOCUS-AC-11] it hides and comes back at its width, and hidden it says that something waits", () => {
  h.waiting = 1
  useNavbarStore.setState({ isExpanded: false })
  show()
  expect(screen.queryByTestId("navbar-toggle-waiting")).toBeNull()
  const shown = () => getComputedStyle(screen.getByTestId("navbar")).visibility !== "hidden"
  fireEvent.keyDown(document.body, { code: "KeyB", ctrlKey: true })
  expect(shown()).toBe(false)
  expect(screen.getByTestId("navbar-toggle-waiting")).toBeTruthy()
  fireEvent.click(screen.getByTestId("navbar-toggle"))
  expect(shown()).toBe(true)
  expect(screen.getByTestId("focus-nav-rail")).toBeTruthy()
})
