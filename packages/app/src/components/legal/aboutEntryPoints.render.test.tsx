/**
 * LGL-AC-3 — About Teros is one step away: the sign-in footer's "About" link (without the
 * attribution line) and the navbar's account menu.
 */
import { act, fireEvent, render, screen } from "@testing-library/react"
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
// The dialog itself is covered by LGL-AC-2; here it only has to open.
vi.mock("./AboutTerosDialog", () => ({
  AboutTerosDialog: ({ open }: { open: boolean }) => (open ? <div data-testid="about-teros" /> : null),
}))

import { TEROS_ATTRIBUTION } from "../../config/legal"
import { currentWindowViewer } from "../../hooks/useWindowViewer"
import { windowRegistry } from "../../services/windowRegistry"
import { useAuthStore } from "../../store/authStore"
import { registerAllWindowTypes } from "../../windows"
import { AuthShell } from "../auth/AuthShell"
import { UserMenu } from "../navbar/UserMenu"

registerAllWindowTypes()
windowRegistry.setViewer(currentWindowViewer)

const wrap = (node: React.ReactNode) => (
  <TamaguiProvider config={config} defaultTheme="light">
    {node}
  </TamaguiProvider>
)

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

describe("About Teros entry points (LGL-REQ-4)", () => {
  it("[LGL-AC-3] the sign-in footer ends with an About link that opens About Teros, without the attribution line", async () => {
    render(wrap(<AuthShell footer>card</AuthShell>))
    expect(screen.getByTestId("auth-footer-note").textContent).not.toContain(TEROS_ATTRIBUTION)
    expect(screen.queryByTestId("about-teros")).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByTestId("auth-footer-about"))
    })
    expect(screen.getByTestId("about-teros")).toBeTruthy()
  })

  it("[LGL-AC-3] the Navbar v5 account menu has an About Teros item that opens it", () => {
    const onAbout = vi.fn()
    useAuthStore.setState({ user: { userId: "u1", email: "a@example.com", role: "user" }, isAuthenticated: true } as any)
    render(wrap(<UserMenu bottom={0} isAdmin={false} onClose={() => {}} onOpen={() => {}} onAbout={onAbout} />))
    expect(screen.getByText("legal.aboutTeros")).toBeTruthy()
    fireEvent.click(screen.getByTestId("user-menu-about"))
    expect(onAbout).toHaveBeenCalledTimes(1)
  })
})
