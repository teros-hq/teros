import { render, screen } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, describe, expect, it, vi } from "vitest"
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
vi.mock("../navbar/PermissionIndicator", () => ({ PermissionIndicator: () => null }))
vi.mock("../../services/terosClientSingleton", () => {
  const anything: any = new Proxy(() => anything, {
    get: (_t, prop) => (prop === "then" ? undefined : anything),
    apply: () => Promise.resolve({}),
  })
  return { getTerosClient: () => anything }
})

import { act } from "@testing-library/react"
import { currentWindowViewer } from "../../hooks/useWindowViewer"
import { windowRegistry } from "../../services/windowRegistry"
import { useAgentAppsSeenStore } from "../../store/agentAppsSeenStore"
import { useAuthStore } from "../../store/authStore"
import { useNavbarStore } from "../../store/navbarStore"
import { useSetupStore } from "../../store/setupStore"
import { pendingAppIds } from "./appRequirements"
import { registerAllWindowTypes } from "../../windows"
import { Navbar } from "../Navbar"
import { UserMenu } from "../navbarV2/UserMenu"

registerAllWindowTypes()
windowRegistry.setViewer(currentWindowViewer)

const app = (id: string, state: string, members?: string[]) => ({
  id,
  kind: "app",
  title: id,
  level: "optional",
  who: "operator",
  state,
  source: "none",
  ...(members ? { members } : {}),
})

const STATUS = {
  edition: "self-hosted",
  isAdmin: true,
  summary: { ready: 0, total: 0, pendingRecommended: 0 },
  capabilities: {},
  requirements: [
    app("oauth.google", "missing", ["mca.google.docs", "mca.google.drive"]),
    app("app.mca.canva", "missing"),
    app("app.mca.twilio", "ready"),
    { ...app("signin.google", "missing"), kind: "feature" },
  ],
} as any

const PENDING = ["mca.google.docs", "mca.google.drive", "mca.canva"]

function signIn(edition: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", role: "admin", edition },
    isAuthenticated: true,
  } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
  useAgentAppsSeenStore.setState({ seen: [] })
})

function renderSidebar() {
  useNavbarStore.setState({ isExpanded: true, isMobileMenuOpen: true, isLoaded: true } as any)
  return render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <Navbar userName="Ada" userRole="admin" />
    </TamaguiProvider>,
  )
}

function renderUserMenu() {
  return render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <UserMenu bottom={0} isAdmin onClose={() => {}} onOpen={() => {}} />
    </TamaguiProvider>,
  )
}

function textBeside(label: string): string {
  return (screen.getByText(label).parentElement?.textContent ?? "").replace(label, "")
}

describe("pendingAppIds", () => {
  it("lists each app that waits on an operator row, apps of a shared OAuth row one by one", () => {
    expect(pendingAppIds(STATUS)).toEqual(PENDING)
  })
  it("is empty for a member, on the cloud and before the status arrives", () => {
    expect(pendingAppIds({ ...STATUS, isAdmin: false })).toEqual([])
    expect(pendingAppIds({ ...STATUS, edition: "cloud" })).toEqual([])
    expect(pendingAppIds(null)).toEqual([])
  })
})

describe("Agent Apps entry carries an unread dot, never a number", () => {
  it("sidebar: dot while a pending app is unseen, gone once seen", () => {
    signIn("self-hosted")
    useSetupStore.setState({ status: STATUS } as any)
    renderSidebar()
    expect(screen.getByTestId("nav-mcas-unseen")).toBeTruthy()
    expect(textBeside("nav.mcas")).toBe("")
    act(() => useAgentAppsSeenStore.getState().markSeen(PENDING))
    expect(screen.queryByTestId("nav-mcas-unseen")).toBeNull()
  })

  it("user menu: same rule", () => {
    signIn("self-hosted")
    useSetupStore.setState({ status: STATUS } as any)
    renderUserMenu()
    expect(screen.getByTestId("user-menu-mcas-unseen")).toBeTruthy()
    expect(textBeside("nav.mcas")).toBe("")
    act(() => useAgentAppsSeenStore.getState().markSeen(PENDING))
    expect(screen.queryByTestId("user-menu-mcas-unseen")).toBeNull()
  })

  it("comes back only for an app that was not seen before", () => {
    signIn("self-hosted")
    useAgentAppsSeenStore.setState({ seen: PENDING })
    useSetupStore.setState({ status: STATUS } as any)
    renderUserMenu()
    expect(screen.queryByTestId("user-menu-mcas-unseen")).toBeNull()
    act(() =>
      useSetupStore.setState({
        status: { ...STATUS, requirements: [...STATUS.requirements, app("app.mca.new", "missing")] },
      } as any),
    )
    expect(screen.getByTestId("user-menu-mcas-unseen")).toBeTruthy()
  })

  it("no dot when nothing is pending", () => {
    signIn("self-hosted")
    useSetupStore.setState({ status: { ...STATUS, requirements: [app("app.mca.twilio", "ready")] } } as any)
    renderSidebar()
    expect(screen.queryByTestId("nav-mcas-unseen")).toBeNull()
  })

  it("no dot on the cloud", () => {
    signIn("cloud")
    useSetupStore.setState({ status: { ...STATUS, edition: "cloud" } } as any)
    renderUserMenu()
    expect(screen.queryByTestId("user-menu-mcas-unseen")).toBeNull()
    expect(textBeside("nav.mcas")).toBe("")
  })
})
