import { act, fireEvent, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { useAuthStore } from "../../store/authStore"
import { useWorkspaceStore } from "../../store/workspaceStore"

const h = vi.hoisted(() => {
  const providers = [
    {
      providerId: "prov_a",
      providerType: "openai-compatible",
      displayName: "StubA",
      status: "active",
      isDefault: true,
      models: [{ modelId: "openai-compatible-qwen3-chat", modelString: "qwen3-chat", kind: "chat" }],
    },
  ]
  return {
    providers,
    listProviders: { fn: null as any },
  }
})

vi.mock("expo-router", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }) }))

vi.mock("../../services/terosClientSingleton", () => {
  const client: any = {
    on: () => {},
    off: () => {},
    isConnected: () => true,
    getBackendBaseUrl: () => "http://x",
    getSessionToken: () => "t",
    agent: {
      listAgents: async () => ({
        agents: [{ agentId: "agent_1", name: "Iria", fullName: "Iria", role: "Helper", selectedModelId: null }],
      }),
      listProviders: (...a: unknown[]) => h.listProviders.fn(...a),
    },
    workspace: {
      listWorkspaceApps: async () => ({ apps: [] }),
      getWorkspace: async () => ({ workspace: { settings: {} } }),
    },
    getAgentApps: async () => [],
    provider: { list: async () => ({ providers: h.providers }) },
    channel: { list: async () => ({ channels: [] }), markRead: async () => ({}) },
    skillRequest: async () => ({ skills: [] }),
  }
  return { getTerosClient: () => client }
})

vi.mock("@tamagui/lucide-icons", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>
  return new Proxy(real, { get: (t, k) => (k in t && t[k as string] ? t[k as string] : () => null) })
})

import { AgentWindowContent } from "./AgentWindowContent"

const initialUser = useAuthStore.getState().user

beforeEach(() => {
  useWorkspaceStore.setState({ activeWorkspaceId: "ws_1" } as any)
  h.listProviders.fn = vi.fn(async () => ({
    agentId: "agent_1",
    selectedProviderId: null,
    selectedModelId: null,
    providers: h.providers,
    resolved: { providerId: "prov_a", modelId: "openai-compatible-qwen3-chat", source: "user_default_provider" },
  }))
})

afterEach(() => {
  useAuthStore.setState({ user: initialUser } as any)
})

async function open(edition: "self-hosted" | "cloud", role = "admin") {
  useAuthStore.setState({ user: { edition, role } } as any)
  const utils = renderWithTamagui(<AgentWindowContent windowId="w" agentId="agent_1" workspaceId="ws_1" />)
  await waitFor(() => expect(utils.getAllByText(/System Default/).length).toBeGreaterThan(0))
  return utils
}

async function openModelTab(utils: ReturnType<typeof renderWithTamagui>) {
  await act(async () => {
    fireEvent.click(utils.getAllByRole("tab").find((e) => e.textContent === "Model")!)
  })
}

describe("agent window, which model System Default is", () => {
  it("on self-hosted the badge and the Model tab name the resolved model", async () => {
    const utils = await open("self-hosted")
    await waitFor(() => expect(utils.getByText("System Default · qwen3-chat")).toBeTruthy())
    await openModelTab(utils)
    await waitFor(() => expect(utils.getAllByText("qwen3-chat").length).toBeGreaterThan(0))
    expect(utils.queryByText("Uses your default provider and model automatically")).toBeNull()
  })

  it("on self-hosted with nothing resolved it says no model is connected", async () => {
    h.listProviders.fn = vi.fn(async () => ({
      agentId: "agent_1",
      selectedProviderId: null,
      selectedModelId: null,
      providers: h.providers,
      resolved: { providerId: null, modelId: null, source: "unresolved" },
    }))
    const utils = await open("self-hosted", "user")
    await openModelTab(utils)
    await waitFor(() => expect(utils.getByText(/No model is connected to this Teros yet/)).toBeTruthy())
    expect(utils.queryByText(/System Default · /)).toBeNull()
  })

  it("on the cloud it renders what dev renders and does not ask", async () => {
    const utils = await open("cloud")
    await openModelTab(utils)
    await waitFor(() => expect(utils.getByText("Uses your default provider and model automatically")).toBeTruthy())
    expect(utils.queryByText(/System Default · /)).toBeNull()
    expect(h.listProviders.fn).not.toHaveBeenCalled()
  })
})

describe("agent window, the model list", () => {
  const catalog = {
    providerId: "prov_b",
    providerType: "anthropic",
    displayName: "Anthropic",
    status: "active",
    isDefault: false,
    models: Array.from({ length: 8 }, (_, i) => ({
      modelId: `anthropic-m${i}`,
      modelString: `claude-m${i}`,
      name: i === 0 ? "Claude Sonnet" : undefined,
      kind: "chat",
    })),
  }

  beforeEach(() => {
    h.providers.push(catalog as any)
  })

  afterEach(() => {
    h.providers.splice(1)
  })

  it("on self-hosted, more than 8 models get the search field, which filters by name and model string", async () => {
    const utils = await open("self-hosted")
    await openModelTab(utils)
    const search = await waitFor(() => utils.getByTestId("agent-model-search"))
    expect(utils.getByPlaceholderText(/9/)).toBeTruthy()
    expect(utils.getByText("Claude Sonnet")).toBeTruthy()
    expect(utils.getByText("anthropic-m0")).toBeTruthy()
    expect(utils.getByText("anthropic-m1")).toBeTruthy()
    expect(utils.getByText("claude-m1")).toBeTruthy()
    expect(utils.getByTestId("agent-model-qwen3-chat").textContent).toContain("qwen3-chat")
    fireEvent.change(search.querySelector("input") ?? search, { target: { value: "sonnet" } })
    await waitFor(() => expect(utils.queryByText("anthropic-m1")).toBeNull())
    expect(utils.getByText("Claude Sonnet")).toBeTruthy()
    expect(utils.queryByTestId("agent-model-qwen3-chat")).toBeNull()
  })

  it("on the cloud there is no search field and the rows read as on dev", async () => {
    const utils = await open("cloud")
    await openModelTab(utils)
    await waitFor(() => expect(utils.getByText("Claude Sonnet")).toBeTruthy())
    expect(utils.queryByTestId("agent-model-search")).toBeNull()
    expect(utils.getByText("anthropic-m1")).toBeTruthy()
    expect(utils.getByText("claude-m1")).toBeTruthy()
    expect(utils.getByTestId("agent-model-qwen3-chat").textContent).toContain("openai-compatible-qwen3-chat")
  })
})
