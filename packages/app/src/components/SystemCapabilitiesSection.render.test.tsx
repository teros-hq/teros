import { fireEvent, render, screen } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, describe, expect, it, vi } from "vitest"
import config from "../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: { defaultValue?: string; count?: number }) =>
        key === "caps.ambientToggle" ? `ambient ${o?.count}` : (o?.defaultValue ?? key),
      i18n: { language: "en-US", changeLanguage: vi.fn() },
    }),
  }
})
vi.mock("../services/terosClientSingleton", () => ({
  getTerosClient: () => ({ agent: {} }),
}))

import { SYSTEM_CAPABILITIES } from "@teros/shared"
import { useAuthStore } from "../store/authStore"
import { SystemCapabilitiesSection } from "./SystemCapabilitiesSection"

function signIn(edition: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", name: "Ada", role: "user", edition },
    isAuthenticated: true,
  } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

const ambientCount = Object.values(SYSTEM_CAPABILITIES).filter((c) => c.group === "ambient").length

const mountAndOpenAmbient = () => {
  render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <SystemCapabilitiesSection agentId="a1" />
    </TamaguiProvider>,
  )
  const toggle = screen.getByText(/^ambient \d+$/)
  const label = toggle.textContent
  fireEvent.click(toggle)
  return label
}

describe("SystemCapabilitiesSection by edition", () => {
  it("lists the Feedback ambient row on Teros cloud", () => {
    signIn("cloud")
    expect(mountAndOpenAmbient()).toBe(`ambient ${ambientCount}`)
    expect(screen.queryByText("feedback")).not.toBeNull()
    expect(screen.queryByText("datetime")).not.toBeNull()
  })

  it("hides the cloud-only Feedback row on a self-hosted install and keeps the others", () => {
    signIn("self-hosted")
    expect(mountAndOpenAmbient()).toBe(`ambient ${ambientCount - 1}`)
    expect(screen.queryByText("feedback")).toBeNull()
    expect(screen.queryByText("datetime")).not.toBeNull()
  })
})
