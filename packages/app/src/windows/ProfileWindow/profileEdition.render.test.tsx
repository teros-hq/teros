import { render, screen, waitFor } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key,
      i18n: { language: "en-US", changeLanguage: vi.fn() },
    }),
  }
})
vi.mock("./ProfileImproveTerosSection", () => ({
  ProfileImproveTerosSection: () => <div data-testid="improve-teros-toggle" />,
}))
vi.mock("./ProfileConversationSummarySection", () => ({
  ProfileConversationSummarySection: () => null,
}))
vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({
    isConnected: () => true,
    on: vi.fn(),
    off: vi.fn(),
    send: vi.fn(async () => ({})),
    profile: {
      getProfile: vi.fn(async () => ({
        displayName: "Ada",
        badges: [],
        consent: { evaluationOptIn: false },
      })),
      getStats: vi.fn(async () => ({ channelCount: 1, agentCount: 1 })),
    },
  }),
}))

import { useAuthStore } from "../../store/authStore"
import { ProfileWindowContent } from "./ProfileWindowContent"

function signIn(edition: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", name: "Ada", role: "user", edition },
    isAuthenticated: true,
  } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

const mount = (props: Record<string, any> = {}) =>
  render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <ProfileWindowContent windowId="w1" {...(props as any)} />
    </TamaguiProvider>,
  )

describe("profile sections per edition", () => {
  it("self-hosted does not show the Help improve Teros toggle", async () => {
    signIn("self-hosted")
    mount()
    await waitFor(() =>
      expect(screen.getAllByText("profile.editProfile").length).toBeGreaterThan(0),
    )
    expect(screen.queryByTestId("improve-teros-toggle")).toBeNull()
  })

  it("self-hosted shows no Help row, which has nowhere to go there", async () => {
    signIn("self-hosted")
    mount()
    await waitFor(() =>
      expect(screen.getAllByText("profile.editProfile").length).toBeGreaterThan(0),
    )
    expect(screen.queryByTestId("profile-help-row")).toBeNull()
    expect(screen.queryByText("profile.helpSub")).toBeNull()
  })

  it("cloud keeps the Help row", async () => {
    signIn("cloud")
    mount()
    await waitFor(() => expect(screen.getByTestId("profile-help-row")).toBeTruthy())
  })

  it("cloud shows the Help improve Teros toggle", async () => {
    signIn("cloud")
    mount()
    await waitFor(() => expect(screen.getByTestId("improve-teros-toggle")).toBeTruthy())
    expect(screen.getByTestId("improve-teros-toggle")).toBeTruthy()
  })
})
