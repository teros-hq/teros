import { cleanup, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

const { state, providerTest, providerList } = vi.hoisted(() => {
  const state: { providers: any[] } = { providers: [] }
  return {
    state,
    providerTest: vi.fn(async () => ({ ok: true })),
    providerList: vi.fn(async () => ({ providers: state.providers })),
  }
})

vi.mock("../../services/terosClientSingleton", () => {
  const client = {
    isConnected: () => true,
    on: () => {},
    off: () => {},
    agent: { listAgents: async () => ({ agents: [] }) },
    provider: { list: providerList, test: providerTest, update: vi.fn(), delete: vi.fn(), add: vi.fn() },
    setup: { createAccount: vi.fn() },
  }
  return { getTerosClient: () => client }
})

import i18n from "../../i18n"
import { useAuthStore } from "../../store/authStore"
import { useSetupStore } from "../../store/setupStore"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { ProvidersWindowContent } from "../../windows/ProvidersWindow/ProvidersWindowContent"
import { CreateAccountPanel } from "../../windows/UsersWindow/CreateAccountPanel"
import { OnboardingWizard } from "./OnboardingWizard"

const working = { providerId: "prov_admin", providerType: "openai-compatible", displayName: "Admin endpoint", models: [], isDefault: true, priority: 100, status: "active", config: {}, createdAt: "t" }

function signIn(role: string, edition: "self-hosted" | "cloud", providers: any[]) {
  state.providers = providers
  useAuthStore.setState({ user: { userId: "u1", email: "a@example.com", role, edition, termsAcceptedAt: "2026-12-01T00:00:00.000Z" } } as any)
}

async function stepsOf(view: ReturnType<typeof renderWithTamagui>) {
  await waitFor(() => expect(providerList).toHaveBeenCalled())
  await waitFor(() => expect(view.getByTestId("onboarding-card")).toBeTruthy())
  return {
    model: view.queryAllByLabelText(i18n.t("onboarding.stepModel")).length > 0,
    line: view.queryByTestId("onboarding-no-instance-model")?.textContent ?? null,
  }
}

afterEach(() => {
  cleanup()
  useAuthStore.setState({ user: null } as any)
  useSetupStore.setState({ capabilities: null } as any)
  providerTest.mockClear()
  providerList.mockClear()
})

describe("the model the admin connects serves the whole self-hosted Teros", () => {
  it("[IPROV-AC-8] a non-admin with a working instance model gets no model step and no line, and tests nothing", async () => {
    await i18n.changeLanguage("en-US")
    signIn("user", "self-hosted", [working])
    const got = await stepsOf(renderWithTamagui(<OnboardingWizard onFinish={() => {}} />))
    expect(got).toEqual({ model: false, line: null })
    expect(providerTest).not.toHaveBeenCalled()
  })

  it("[IPROV-AC-8] a non-admin without an instance model gets the plain line and no setup form", async () => {
    signIn("user", "self-hosted", [])
    const got = await stepsOf(renderWithTamagui(<OnboardingWizard onFinish={() => {}} />))
    expect(got.model).toBe(false)
    expect(got.line).toContain("Ask the person who runs it")
  })

  it("[IPROV-AC-8] the admin's wizard is unchanged: model step without a working model, none with one", async () => {
    signIn("admin", "self-hosted", [])
    const first = renderWithTamagui(<OnboardingWizard onFinish={() => {}} />)
    expect(await stepsOf(first)).toEqual({ model: true, line: null })
    first.unmount()
    signIn("super", "self-hosted", [working])
    expect(await stepsOf(renderWithTamagui(<OnboardingWizard onFinish={() => {}} />))).toEqual({ model: false, line: null })
    expect(providerTest).toHaveBeenCalledWith("prov_admin")
  })

  it("[IPROV-AC-8] cloud is unchanged: no model step and no line, whatever the role", async () => {
    for (const role of ["user", "admin"]) {
      signIn(role, "cloud", [])
      const view = renderWithTamagui(<OnboardingWizard onFinish={() => {}} />)
      expect(await stepsOf(view)).toEqual({ model: false, line: null })
      view.unmount()
    }
  })

  it("[IPROV-AC-8] a non-admin sees the instance providers read-only: Add and every action disabled, with the reason", async () => {
    signIn("user", "self-hosted", [working])
    const view = renderWithTamagui(<ProvidersWindowContent windowId="w" />)
    await waitFor(() => expect(view.getByText("Admin endpoint")).toBeTruthy())
    expect(view.getByTestId("providers-add").getAttribute("aria-disabled")).toBe("true")
    expect(view.getByTestId("providers-add-reason").textContent).toMatch(/Only an admin of this Teros connects or changes models/)
    fireEvent.click(view.getByTestId("provider-card-header"))
    await waitFor(() => expect(view.getByText("Delete")).toBeTruthy())
    expect(view.getAllByText(/Only an admin of this Teros connects or changes models/)).toHaveLength(1)
    expect(providerTest).not.toHaveBeenCalled()
  })

  it("[IPROV-AC-8] an admin and a cloud person keep the Providers window as it was", async () => {
    for (const [role, edition] of [["admin", "self-hosted"], ["user", "cloud"]] as const) {
      signIn(role, edition, [working])
      const view = renderWithTamagui(<ProvidersWindowContent windowId="w" />)
      await waitFor(() => expect(view.getByText("Admin endpoint")).toBeTruthy())
      expect(view.queryByText(/Only an admin of this Teros/)).toBeNull()
      expect(view.getByTestId("providers-add").getAttribute("aria-disabled")).not.toBe("true")
      view.unmount()
    }
  })

  it("[IPROV-AC-8] creating an account in Users says the new person uses the admin's models", () => {
    signIn("admin", "self-hosted", [])
    useSetupStore.setState({ capabilities: { voiceNotes: false, memory: false, email: false, backgroundModel: true } } as any)
    const view = renderWithTamagui(<CreateAccountPanel onCreated={() => {}} />)
    fireEvent.click(view.getByTestId("users-create-account-open"))
    expect(view.getByTestId("create-account-models").textContent).toContain("on your account")
  })
})
