import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { useAuthStore } from "../../../store/authStore"
import "../../../i18n"
import { type ModelConnection, ModelStep } from "./ModelStep"

const provider = {
  add: vi.fn(),
  test: vi.fn(async () => ({ ok: true, reply: "Hola, soy Iria", testedModel: "glm-5.3", models: [{ id: "glm-5.3" }] })),
  delete: vi.fn(async () => ({})),
  update: vi.fn(async () => ({})),
  list: vi.fn(async () => ({ providers: [] as any[] })),
}

const client = { provider, isConnected: () => true, on: () => {}, off: () => {} }

vi.mock("../../../services/terosClientSingleton", () => ({
  getTerosClient: () => client,
}))

const initialUser = useAuthStore.getState().user

beforeEach(() => {
  useAuthStore.setState({ user: { edition: "self-hosted", role: "admin" } } as any)
  for (const f of Object.values(provider)) f.mockClear()
})

afterEach(() => {
  useAuthStore.setState({ user: initialUser } as any)
})

const CONNECTED: ModelConnection = { providerId: "prov_1", providerName: "Helmcode", reply: "Hola, soy Iria", modelNote: "" }

function step(props: Partial<React.ComponentProps<typeof ModelStep>> = {}) {
  const footer: any[] = []
  const utils = renderWithTamagui(
    <ModelStep
      agentName="Iria"
      onComplete={() => {}}
      setFooterConfig={(c) => footer.push(c)}
      registerContinueHandler={() => {}}
      {...props}
    />,
  )
  return { utils, footer }
}

describe("coming back to the model step", () => {
  it("shows the provider already connected, Continue on, and adds nothing", async () => {
    const { utils, footer } = step({ connection: CONNECTED })
    expect(utils.getByTestId("model-step-connected")).toBeTruthy()
    expect(utils.getByText("Hola, soy Iria")).toBeTruthy()
    await waitFor(() => expect(footer.at(-1)?.continueDisabled).toBe(false))
    expect(provider.add).not.toHaveBeenCalled()
    expect(provider.list).not.toHaveBeenCalled()
  })

  it("after a reload, finds the default provider, probes it and keeps it even if the probe fails", async () => {
    provider.list.mockResolvedValueOnce({
      providers: [{ providerId: "prov_9", displayName: "Helmcode", isDefault: true, status: "active" }],
    })
    const { utils } = step()
    await waitFor(() => expect(utils.getByTestId("model-step-connected")).toBeTruthy())
    expect(provider.test).toHaveBeenCalledWith("prov_9", { probe: true })
    expect(provider.add).not.toHaveBeenCalled()
  })

  it("Quitar removes the provider and shows the form again", async () => {
    const onConnection = vi.fn()
    const { utils } = step({ connection: CONNECTED, onConnection })
    await act(async () => {
      fireEvent.click(utils.getByTestId("model-step-remove"))
    })
    expect(provider.delete).toHaveBeenCalledWith("prov_1")
    expect(onConnection).toHaveBeenCalledWith(null)
    expect(utils.queryByTestId("model-step-connected")).toBeNull()
  })
})
