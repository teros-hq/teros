import "../../i18n"
import { act, render } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"
import { useAuthStore } from "../../store/authStore"

const h = vi.hoisted(() => ({
  client: {
    connected: true,
    isConnected: () => true,
    isConnectedOrConnecting: () => true,
    connect: () => {},
    on: () => {},
    off: () => {},
  },
}))

vi.mock("expo-router", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn() }) }))
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("./useSocialAuth", () => ({
  useSocialAuth: () => ({ google: vi.fn(), github: vi.fn(), microsoft: vi.fn() }),
}))
vi.mock("./useSignInMethods", () => ({
  useSignInMethods: () => ({ email: true, google: false, github: false, microsoft: false }),
}))
vi.mock("../setup/useSignUpStatus", () => ({ useEmailSignUpAvailable: () => false }))

import Forgot from "../../../app/(auth)/login/forgot"
import SignUp from "../../../app/(auth)/login/signup"

async function renderPage(Page: () => any) {
  let utils!: ReturnType<typeof render>
  await act(async () => {
    utils = render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <Page />
      </TamaguiProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return utils
}

function look(el: HTMLElement) {
  const leaf = Array.from(el.querySelectorAll("*")).find(
    (n) => n.childElementCount === 0 && (n.textContent ?? "").trim().length > 10,
  ) as HTMLElement
  return {
    bg: getComputedStyle(el).backgroundColor,
    border: getComputedStyle(el).borderTopColor,
    text: getComputedStyle(leaf).color,
  }
}

beforeEach(() => {
  ;(window as any).__TEROS_CONFIG__ = { backendUrl: "", wsUrl: "", edition: "self-hosted" }
  useAuthStore.setState({ user: null, sessionToken: null, isAuthenticated: false, isHydrated: true } as any)
})

describe("this Teros cannot send email", () => {
  it("is the same amber banner on sign-up and on forgot-password, with no extra wrapper on sign-up", async () => {
    const signup = await renderPage(SignUp)
    const off = signup.getByTestId("signup-email-off")
    const signupLook = look(off)
    expect(off.parentElement?.getAttribute("style") ?? "").not.toMatch(/margin-top: 12px/)
    signup.unmount()

    const forgot = await renderPage(Forgot)
    const forgotLook = look(forgot.getByTestId("forgot-password-no-email"))
    forgot.unmount()

    expect(forgotLook).toEqual(signupLook)
  })
})
