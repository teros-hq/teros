import "../../i18n"
import { act, render } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"
import { DEFAULT_EDITION, installEditionMemory, rememberedEdition, resolvePublicEdition } from "../../config/edition"
import { useAuthStore } from "../../store/authStore"

const h = vi.hoisted(() => ({
  client: {
    connected: true,
    isConnected: () => true,
    isConnectedOrConnecting: () => true,
    connect: () => {},
    setSessionToken: () => {},
    authenticateDev: async () => {},
    on: () => {},
    off: () => {},
  },
}))

vi.mock("expo-router", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }))
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("./useSocialAuth", () => ({
  useSocialAuth: () => ({ google: vi.fn(), github: vi.fn(), microsoft: vi.fn() }),
}))

import Login from "../../../app/(auth)/login/index"

const originalWsUrl = process.env.EXPO_PUBLIC_WS_URL

async function renderLogin() {
  let utils!: ReturnType<typeof render>
  await act(async () => {
    utils = render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <Login />
      </TamaguiProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  return utils
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_WS_URL = "wss://be.teros.ai/ws"
  vi.stubEnv("EXPO_PUBLIC_TEROS_EDITION", "")
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: false })),
  )
  window.localStorage.clear()
  delete (window as any).__TEROS_CONFIG__
  useAuthStore.setState({
    user: null,
    sessionToken: null,
    isAuthenticated: false,
    isHydrated: true,
  } as any)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  process.env.EXPO_PUBLIC_WS_URL = originalWsUrl
  window.localStorage.clear()
  delete (window as any).__TEROS_CONFIG__
})

describe("sign-in page per edition", () => {
  it("self-hosted: no Teros support address and no private alpha", async () => {
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: "", wsUrl: "", edition: "self-hosted" }
    const { getByTestId, container } = await renderLogin()
    expect(getByTestId("login-help-line").textContent).toContain(
      "Ask the person who runs this Teros",
    )
    expect(container.textContent).not.toMatch(/@teros\.ai/)
    expect(container.textContent).not.toMatch(/private alpha/i)
    // LGL-REQ-4: the footer note ends with the About link
    expect(getByTestId("auth-footer-note").textContent).toBe(
      "Teros · Your session lasts 30 days in this browser · About",
    )
  })

  it("a self-hosted container's config.js wins over a cloud edition remembered on the device", async () => {
    window.localStorage.setItem("teros.edition", "cloud")
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: "", wsUrl: "", edition: "self-hosted" }
    const { getByTestId, container } = await renderLogin()
    expect(getByTestId("login-help-line").textContent).toContain(
      "Ask the person who runs this Teros",
    )
    expect(container.textContent).not.toMatch(/@teros\.ai/)
  })

})

describe("private tree with nothing configured", () => {
  it.runIf(DEFAULT_EDITION === "cloud")("a cloud web build with no config.js and no build variable shows the cloud text, as on origin/dev", async () => {
    const { getByTestId, container } = await renderLogin()
    expect(getByTestId("login-help-line").textContent).toMatch(/\S+@teros\.ai/)
    expect(container.textContent).not.toMatch(/Ask the person who runs this Teros/)
  })
})

describe("public edition resolution", () => {
  it("the signed-in user's edition wins, then the runtime config, then the device memory, then the tree default", () => {
    expect(resolvePublicEdition(undefined)).toBe(DEFAULT_EDITION)
    window.localStorage.setItem("teros.edition", "cloud")
    expect(resolvePublicEdition(undefined)).toBe("cloud")
    ;(window as any).__TEROS_CONFIG__ = { edition: "self-hosted" }
    expect(resolvePublicEdition(undefined)).toBe("self-hosted")
    expect(resolvePublicEdition("cloud")).toBe("cloud")
  })

  it("remembers the edition of every signed-in user", () => {
    const stop = installEditionMemory()
    useAuthStore.setState({
      user: { userId: "u1", email: "a@example.com", edition: "cloud" },
    } as any)
    expect(rememberedEdition()).toBe("cloud")
    useAuthStore.setState({ user: null } as any)
    expect(rememberedEdition()).toBe("cloud")
    stop()
  })
})
