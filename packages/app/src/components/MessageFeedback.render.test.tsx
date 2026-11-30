import { render } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, describe, expect, it, vi } from "vitest"
import config from "../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
      i18n: { language: "en-US", changeLanguage: vi.fn() },
    }),
  }
})
vi.mock("../services/terosClientSingleton", () => ({
  getTerosClient: () => ({ feedback: {} }),
}))

import { useAuthStore } from "../store/authStore"
import { MessageFeedback } from "./MessageFeedback"

function signIn(edition: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", name: "Ada", role: "user", edition },
    isAuthenticated: true,
  } as any)
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

const mount = () =>
  render(
    <TamaguiProvider config={config} defaultTheme="dark">
      <MessageFeedback messageId="m1" channelId="c1" messageText="hello" />
    </TamaguiProvider>,
  )

describe("MessageFeedback actions by edition", () => {
  it("offers the report flag on Teros cloud", () => {
    signIn("cloud")
    const { container } = mount()
    expect(container.querySelector('[aria-label="feedback.copy"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="feedback.report"]')).not.toBeNull()
  })

  it("keeps thumbs and copy but offers no report flag on a self-hosted install", () => {
    signIn("self-hosted")
    const { container } = mount()
    expect(container.querySelector('[aria-label="feedback.thumbsUp"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="feedback.copy"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="feedback.report"]')).toBeNull()
  })
})
