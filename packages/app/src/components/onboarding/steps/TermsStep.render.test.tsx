import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

const send = vi.fn(async () => ({}))
vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => ({ send }) }))

import i18n from "../../../i18n"
import { useAuthStore } from "../../../store/authStore"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import type { StepFooterConfig } from "../StepFooter"
import { buildOnboardingSteps } from "../onboardingSteps"
import { TermsStep } from "./TermsStep"

function mount(edition: "self-hosted" | "cloud") {
  useAuthStore.setState({ user: { userId: "u1", email: "a@example.com", role: "admin", edition } } as any)
  const footer: { config: StepFooterConfig; next: () => void } = { config: {}, next: () => {} }
  const onComplete = vi.fn()
  const view = renderWithTamagui(
    <TermsStep
      userName="Admin"
      setFooterConfig={(c) => (footer.config = c)}
      registerContinueHandler={(h) => (footer.next = h)}
      onComplete={onComplete}
    />,
  )
  return { view, footer, onComplete }
}

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
  send.mockClear()
})

describe("terms are step 1 of the wizard", () => {
  it("the terms step comes first only for someone who has not accepted them", () => {
    expect(buildOnboardingSteps({ edition: "self-hosted", needsModel: true, needsTerms: true })).toEqual([
      "terms",
      "welcome",
      "model",
      "about",
      "done",
    ])
    expect(buildOnboardingSteps({ edition: "self-hosted", needsModel: true, needsTerms: false })[0]).toBe("welcome")
  })

  it("self-hosted: badge, greeting, the four facts and the license box; Get started off with its reason until ticked", async () => {
    await i18n.changeLanguage("en-US")
    const { view, footer, onComplete } = mount("self-hosted")
    expect(view.getByText(i18n.t("auth.selfHosted"))).toBeTruthy()
    expect(view.getByText(i18n.t("auth.welcomeUser", { name: "Admin" }))).toBeTruthy()
    expect(view.getByText(i18n.t("auth.selfHostedNotice2"))).toBeTruthy()
    expect(footer.config.continueDisabled).toBe(true)
    expect(footer.config.continueDisabledReason).toBe(i18n.t("onboarding.acceptToContinue"))
    act(() => footer.next())
    expect(send).not.toHaveBeenCalled()
    fireEvent.click(view.getByTestId("welcome-terms"))
    await waitFor(() => expect(footer.config.continueDisabled).toBe(false))
    await act(async () => footer.next())
    expect(send).toHaveBeenCalledWith("profile", "accept-terms", {})
    await waitFor(() => expect(onComplete).toHaveBeenCalled())
    expect(useAuthStore.getState().user?.termsAcceptedAt).toBeTruthy()
  })

  it("cloud: the private beta badge and facts", async () => {
    await i18n.changeLanguage("en-US")
    const { view } = mount("cloud")
    expect(view.getByText(i18n.t("auth.privateBeta"))).toBeTruthy()
    expect(view.getByText(i18n.t("auth.betaNotice1"))).toBeTruthy()
  })
})
