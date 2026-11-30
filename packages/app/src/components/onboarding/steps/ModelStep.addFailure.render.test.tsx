import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { useAuthStore } from "../../../store/authStore"
import "../../../i18n"
import { discoveryErrorText, ModelStep } from "./ModelStep"
import { ProvidersWindowContent, ProviderCard } from "../../../windows/ProvidersWindow/ProvidersWindowContent"

const provider = {
  add: vi.fn(),
  test: vi.fn(),
  delete: vi.fn(async () => ({})),
  update: vi.fn(async () => ({})),
  list: vi.fn(async () => ({ providers: [] as any[] })),
}

const client = { provider, isConnected: () => true, on: () => {}, off: () => {} }

vi.mock("../../../services/terosClientSingleton", () => ({
  getTerosClient: () => client,
}))

const UNREACHABLE = "Cannot connect to Ollama at http://host.docker.internal:9: Unable to connect. Is the computer able to access the url?"

const initialUser = useAuthStore.getState().user

beforeEach(() => {
  useAuthStore.setState({ user: { edition: "self-hosted", role: "admin" } } as any)
  for (const f of Object.values(provider)) f.mockClear()
})

afterEach(() => {
  useAuthStore.setState({ user: initialUser } as any)
})

function fillOllama(utils: ReturnType<typeof renderWithTamagui>) {
  fireEvent.click(utils.getByText("Ollama Local"))
  const name = utils.getByDisplayValue("Ollama Local")
  fireEvent.change(name, { target: { value: "Qwen" } })
  fireEvent.change(utils.getByPlaceholderText("http://localhost:11434"), {
    target: { value: "http://host.docker.internal:9" },
  })
}

describe("adding a provider that does not answer", () => {
  it("onboarding model step: says what failed with the address and what to check, and keeps what was typed", async () => {
    provider.add.mockRejectedValue(new Error(UNREACHABLE))
    const utils = renderWithTamagui(
      <ModelStep agentName="Iria" onComplete={() => {}} setFooterConfig={() => {}} registerContinueHandler={() => {}} />,
    )
    fillOllama(utils)
    await act(async () => {
      fireEvent.click(utils.getByText("Add Provider"))
    })
    await waitFor(() => expect(utils.getByText(/Could not reach http:\/\/host\.docker\.internal:9/)).toBeTruthy())
    expect(utils.getByText(/Check the address, and that the server is running/)).toBeTruthy()
    expect(utils.getByDisplayValue("Qwen")).toBeTruthy()
    expect(utils.getByDisplayValue("http://host.docker.internal:9")).toBeTruthy()
  })

  it("onboarding model step: a probe that fails keeps the form and its values too", async () => {
    provider.add.mockResolvedValue({ provider: { providerId: "prov_1" } })
    provider.test.mockResolvedValue({ ok: false, error: "The model did not answer" })
    const utils = renderWithTamagui(
      <ModelStep agentName="Iria" onComplete={() => {}} setFooterConfig={() => {}} registerContinueHandler={() => {}} />,
    )
    fillOllama(utils)
    await act(async () => {
      fireEvent.click(utils.getByText("Add Provider"))
    })
    await waitFor(() => expect(utils.getByText("The model did not answer")).toBeTruthy())
    expect(provider.delete).toHaveBeenCalledWith("prov_1")
    expect(utils.getByDisplayValue("Qwen")).toBeTruthy()
    expect(utils.getByDisplayValue("http://host.docker.internal:9")).toBeTruthy()
  })

  it("Providers > Add on self-hosted: a provider whose probe fails is removed, the form stays filled, the reason is shown", async () => {
    provider.add.mockResolvedValue({ provider: { providerId: "prov_2" } })
    provider.test.mockResolvedValue({ ok: false, error: "The model did not answer" })
    const utils = renderWithTamagui(<ProvidersWindowContent windowId="w" />)
    await waitFor(() => expect(utils.getByTestId("providers-add")).toBeTruthy())
    fireEvent.click(utils.getByText("Add"))
    await waitFor(() => expect(utils.getByText("Ollama Local")).toBeTruthy())
    fillOllama(utils)
    await act(async () => {
      fireEvent.click(utils.getAllByText("Add Provider").at(-1)!)
    })
    await waitFor(() => expect(utils.getByText("The model did not answer")).toBeTruthy())
    expect(provider.test).toHaveBeenCalledWith("prov_2", { probe: true })
    expect(provider.delete).toHaveBeenCalledWith("prov_2")
    expect(utils.getByDisplayValue("Qwen")).toBeTruthy()
    expect(utils.getByDisplayValue("http://host.docker.internal:9")).toBeTruthy()
  })
})

describe("a saved provider that never answered", () => {
  const leftover = {
    providerId: "prov_old",
    providerType: "ollama",
    displayName: "Qwen",
    config: { baseUrl: "http://host.docker.internal:9" },
    models: [],
    isDefault: true,
    priority: 100,
    status: "active" as const,
    createdAt: new Date(0).toISOString(),
  }
  const card = (p: any) =>
    renderWithTamagui(
      <ProviderCard
        provider={p}
        onTest={() => {}}
        onDelete={() => {}}
        onSetDefault={() => {}}
        onSetDefaultModel={() => {}}
        testing={false}
        settingDefault={false}
      />,
    )

  it("is not shown as Active nor as zero retention, and never says it runs on this machine", () => {
    const utils = card(leftover)
    expect(utils.queryByText("Active")).toBeNull()
    expect(utils.getByText("Not answering")).toBeTruthy()
    fireEvent.click(utils.getByTestId("provider-card-header"))
    expect(utils.queryByTestId("retention-notice-zdr")).toBeNull()
    expect(utils.queryByText(/never leaves your machine|never leave your machine/i)).toBeNull()
    expect(utils.getByText("Delete")).toBeTruthy()
  })

  it("catalog models written into a record that never answered do not make it look working", () => {
    const utils = card({
      ...leftover,
      models: [{ modelId: "ollama-qwen3-coder-30b", modelString: "qwen3-coder:30b", capabilities: { streaming: true, tools: true, vision: false } }],
    })
    expect(utils.queryByText("Active")).toBeNull()
    expect(utils.getByText("Not answering")).toBeTruthy()
    fireEvent.click(utils.getByTestId("provider-card-header"))
    expect(utils.queryByTestId("retention-notice-zdr")).toBeNull()
  })

  it("an Ollama that answered at a public address does not get the local promise either", () => {
    const utils = card({
      ...leftover,
      config: { baseUrl: "https://ollama.example.com" },
      models: [{ modelId: "m", modelString: "m", capabilities: { streaming: true, tools: true, vision: false } }],
      lastTestedAt: new Date(0).toISOString(),
    })
    expect(utils.getByText("Active")).toBeTruthy()
    fireEvent.click(utils.getByTestId("provider-card-header"))
    expect(utils.queryByTestId("retention-notice-zdr")).toBeNull()
  })

  it("an Ollama on this machine that answered keeps the local promise", () => {
    const utils = card({
      ...leftover,
      config: { baseUrl: "http://host.docker.internal:11434" },
      models: [{ modelId: "m", modelString: "m", capabilities: { streaming: true, tools: true, vision: false } }],
      lastTestedAt: new Date(0).toISOString(),
    })
    fireEvent.click(utils.getByTestId("provider-card-header"))
    expect(utils.getByTestId("retention-notice-zdr")).toBeTruthy()
  })
})

describe("the reason a person reads for each Ollama failure", () => {
  const t = (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}`
  const at = "http://host.docker.internal:9"
  it("names the address and what to check", () => {
    expect(discoveryErrorText(`Cannot connect to Ollama at ${at}: fetch failed`, t)).toContain("discovery.unreachable")
    expect(discoveryErrorText(`Cannot connect to Ollama at ${at}: HTTP 500 Internal Server Error: {}`, t)).toContain("discovery.httpError")
    expect(discoveryErrorText(`Cannot connect to Ollama at ${at}: HTTP 401 Unauthorized: {}`, t)).toContain("discovery.httpError")
    expect(discoveryErrorText(`Cannot connect to Ollama at ${at}: HTTP 404 Not Found: {}`, t)).toContain("discovery.httpError")
    expect(discoveryErrorText("No models discovered for this provider", t, at)).toBe(`onboarding.endpointModels.discovery.ollamaEmpty {"url":"${at}"}`)
    expect(discoveryErrorText(`${at} did not answer within 25 seconds`, t)).toContain("discovery.timeout")
  })
})
