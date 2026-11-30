import "../../i18n"
import { act, render } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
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

import SignUp from "../../../app/(auth)/login/signup"

async function renderSignUp() {
  let utils!: ReturnType<typeof render>
  await act(async () => {
    utils = render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <SignUp />
      </TamaguiProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return utils
}

beforeEach(() => {
  window.localStorage.clear()
  delete (window as any).__TEROS_CONFIG__
  useAuthStore.setState({ user: null, sessionToken: null, isAuthenticated: false, isHydrated: true } as any)
})

afterEach(() => {
  window.localStorage.clear()
  delete (window as any).__TEROS_CONFIG__
})

describe("sign-up terms per edition", () => {
  it("self-hosted asks to accept the license, not the hosted Terms of Service", async () => {
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: "", wsUrl: "", edition: "self-hosted" }
    const { getByTestId, container } = await renderSignUp()
    expect(getByTestId("signup-terms").textContent).toContain("I accept the license")
    expect(container.textContent).not.toMatch(/Terms of Service/)
    expect(getByTestId("signup-license-link")).toBeTruthy()
  })

  it("cloud keeps the Terms of Service", async () => {
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: "", wsUrl: "", edition: "cloud" }
    const { getByTestId, queryByTestId } = await renderSignUp()
    expect(getByTestId("signup-terms").textContent).toContain("Terms of Service")
    expect(queryByTestId("signup-license-link")).toBeNull()
  })
})
