import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { useAuthStore } from "../../store/authStore"
import { ProvidersWindowContent } from "./ProvidersWindowContent"

const provider = {
  completeOAuth: vi.fn(async () => ({ providerId: "prov_oauth" })),
  test: vi.fn(),
  delete: vi.fn(async () => ({})),
  list: vi.fn(async () => ({ providers: [] as any[] })),
}

const client = { provider, isConnected: () => true, on: () => {}, off: () => {} }

vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => client,
}))

vi.mock("../../components/onboarding/AddProviderForm", async (importOriginal) => {
  const actual: any = await importOriginal()
  return {
    ...actual,
    AddProviderForm: ({ onCompleteOAuth }: { onCompleteOAuth: (v: string, u?: string) => void }) => (
      <button type="button" onClick={() => onCompleteOAuth("verifier", "http://cb")}>
        finish-oauth
      </button>
    ),
  }
})

const initialUser = useAuthStore.getState().user

afterEach(() => {
  useAuthStore.setState({ user: initialUser } as any)
})

beforeEach(() => {
  for (const f of Object.values(provider)) f.mockClear()
  provider.test.mockResolvedValue({ ok: false, error: "The model did not answer" })
})

async function finishOAuth(edition: "self-hosted" | "cloud") {
  useAuthStore.setState({ user: { edition, role: "admin" } } as any)
  const utils = renderWithTamagui(<ProvidersWindowContent windowId="w" />)
  await waitFor(() => expect(utils.getByTestId("providers-add")).toBeTruthy())
  fireEvent.click(utils.getByTestId("providers-add"))
  await act(async () => {
    fireEvent.click(utils.getByText("finish-oauth"))
  })
  return utils
}

describe("Providers window, a provider connected by OAuth whose test fails", () => {
  it("on self-hosted it is removed and the reason is shown in the window's error place", async () => {
    const utils = await finishOAuth("self-hosted")
    await waitFor(() => expect(utils.getByText("The model did not answer")).toBeTruthy())
    expect(provider.test).toHaveBeenCalledWith("prov_oauth", { probe: true })
    expect(provider.delete).toHaveBeenCalledWith("prov_oauth")
  })

  it("on the cloud it is kept and only tested, as on dev", async () => {
    await finishOAuth("cloud")
    await waitFor(() => expect(provider.list).toHaveBeenCalledTimes(2))
    expect(provider.test).toHaveBeenCalledWith("prov_oauth")
    expect(provider.delete).not.toHaveBeenCalled()
  })
})
