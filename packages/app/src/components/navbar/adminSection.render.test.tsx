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
vi.mock("../waiting/WaitingEntry", () => ({ WaitingEntry: () => null, WaitingCount: () => null }))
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
import { registerAllWindowTypes } from "../../windows"
import { UserMenu } from "./UserMenu"
import { ADMIN_NAV_TYPES, visibleAdminNavTypes } from "./adminNavTypes"

registerAllWindowTypes()
windowRegistry.setViewer(currentWindowViewer)

function signIn(edition: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", role: "admin", edition },
    isAuthenticated: true,
  } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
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
