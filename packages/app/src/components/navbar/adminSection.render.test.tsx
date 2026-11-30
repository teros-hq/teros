import { render, screen, within } from "@testing-library/react"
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

import { currentWindowViewer } from "../../hooks/useWindowViewer"
import { windowRegistry } from "../../services/windowRegistry"
import { useAuthStore } from "../../store/authStore"
import { useNavbarStore } from "../../store/navbarStore"
import { registerAllWindowTypes } from "../../windows"
import { Navbar } from "../Navbar"
import { UserMenu } from "../navbarV2/UserMenu"
import { ADMIN_NAV_TYPES, visibleAdminNavTypes } from "./adminNavTypes"

registerAllWindowTypes()
windowRegistry.setViewer(currentWindowViewer)

const ALL_NINE = [
  "nav.setup",
  "nav.agentCores",
  "nav.mcas",
  "nav.users",
  "Monitoring",
  "Latitude Signals",
  "nav.featureFlags",
  "nav.terosProvider",
]
const BOTH_EDITIONS = ["nav.setup", "nav.mcas", "nav.users"]
const CLOUD = ALL_NINE.filter((label) => label !== "nav.setup")

function signIn(edition: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", role: "admin", edition },
    isAuthenticated: true,
  } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

function adminLabels(): string[] {
  const head = screen.getByText("nav.admin")
  let section: HTMLElement | null = head.parentElement
  while (section && !within(section).queryByText("nav.users")) section = section.parentElement
  if (!section) return []
  const known = new Set([...ALL_NINE])
  return Array.from(section.querySelectorAll("*"))
    .filter((el) => el.children.length === 0 && known.has(el.textContent ?? ""))
    .map((el) => el.textContent as string)
}

const mountNavbar = () => {
  useNavbarStore.setState({ isExpanded: true, isMobileMenuOpen: true, isLoaded: true } as any)
  return render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <Navbar userName="Ada" userRole="admin" />
    </TamaguiProvider>,
  )
}

describe("sidebar Admin section per edition", () => {
  it("self-hosted shows exactly Setup, Apps and Users", () => {
    signIn("self-hosted")
    mountNavbar()
    expect(adminLabels()).toEqual(BOTH_EDITIONS)
  })

  it("cloud shows every entry but Setup", () => {
    signIn("cloud")
    mountNavbar()
    expect(adminLabels()).toEqual(CLOUD)
    expect(screen.queryByText("nav.setup")).toBeNull()
  })
})

describe("user menu Administration group per edition", () => {
  const mountMenu = () =>
    render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <UserMenu bottom={0} isAdmin onClose={() => {}} onOpen={() => {}} />
      </TamaguiProvider>,
    )

  it("self-hosted lists only the both-edition entries", () => {
    signIn("self-hosted")
    mountMenu()
    expect(screen.getByText("nav.users")).toBeTruthy()
    expect(screen.getByText("nav.setup")).toBeTruthy()
    for (const key of [
      "nav.agentCores",
      "nav.featureFlags",
      "nav.monitoring",
      "nav.latitudeSignals",
      "nav.terosProvider",
    ]) {
      expect(screen.queryByText(key)).toBeNull()
    }
  })

  it("cloud lists every entry but Setup", () => {
    signIn("cloud")
    mountMenu()
    expect(screen.queryByText("nav.setup")).toBeNull()
    for (const key of [
      "nav.agentCores",
      "nav.mcas",
      "nav.users",
      "nav.monitoring",
      "nav.latitudeSignals",
      "nav.featureFlags",
      "nav.terosProvider",
    ]) {
      expect(screen.getByText(key)).toBeTruthy()
    }
  })
})

describe("visibleAdminNavTypes", () => {
  it("reads the window registry declaration", () => {
    expect(visibleAdminNavTypes({ role: "admin", edition: "cloud" })).toEqual(ADMIN_NAV_TYPES.filter((type) => type !== "setup"))
    expect(visibleAdminNavTypes({ role: "admin", edition: "self-hosted" })).toEqual([
      "setup",
      "mcas",
      "users",
    ])
    expect(visibleAdminNavTypes({ role: "user", edition: "cloud" })).toEqual([])
  })
})
