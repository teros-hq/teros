/**
 * SKWS-REQ-2: the backend refuses a read of an agent's skills with no
 * workspace. The agent window's Skills tab must send the window's workspace,
 * or the tab shows the "workspaceId is required" error to everyone.
 */
import { act, fireEvent, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { useAuthStore } from "../../store/authStore"
import { useWorkspaceStore } from "../../store/workspaceStore"

const h = vi.hoisted(() => ({
  skillRequest: null as any,
}))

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
      listProviders: async () => ({ providers: [], resolved: { providerId: null, modelId: null, source: "unresolved" } }),
    },
    workspace: {
      listWorkspaceApps: async () => ({ apps: [] }),
      getWorkspace: async () => ({ workspace: { settings: {} } }),
    },
    getAgentApps: async () => [],
    provider: { list: async () => ({ providers: [] }) },
    channel: { list: async () => ({ channels: [] }), markRead: async () => ({}) },
    skillRequest: (...a: unknown[]) => h.skillRequest(...a),
  }
  return { getTerosClient: () => client }
})

vi.mock("@tamagui/lucide-icons", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>
  return new Proxy(real, { get: (t, k) => (k in t && t[k as string] ? t[k as string] : () => null) })
})

import { AgentWindowContent } from "./AgentWindowContent"

describe("agent window, the Skills tab", () => {
  it("[SKWS-AC-2] reads the agent's skills in the window's workspace", async () => {
    h.skillRequest = vi.fn(async () => ({ skills: [] }))
    useWorkspaceStore.setState({ activeWorkspaceId: "ws_1" } as any)
    useAuthStore.setState({ user: { edition: "self-hosted", role: "user" } } as any)
    const utils = renderWithTamagui(<AgentWindowContent windowId="w" agentId="agent_1" workspaceId="ws_1" />)
    const tab = await waitFor(() => utils.getAllByRole("tab").find((e) => e.textContent?.startsWith("Skills"))!)
    await act(async () => {
      fireEvent.click(tab)
    })
    await waitFor(() =>
      expect(h.skillRequest).toHaveBeenCalledWith("skill.get-agent-skills", { agentId: "agent_1", workspaceId: "ws_1" }),
    )
    expect(h.skillRequest).not.toHaveBeenCalledWith("skill.get-agent-skills", { agentId: "agent_1" })
  })
})
