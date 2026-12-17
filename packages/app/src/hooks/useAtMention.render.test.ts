/**
 * @-mentions list the projects of the Tasks tree (UTT-REQ-1: the app calls no
 * `project.*` action; the projects are the tree's project nodes, read with the
 * Tasks app's `list-projects`).
 *
 *   cd packages/app && npx vitest run src/hooks/useAtMention
 */
import { act, renderHook, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const requests: string[] = []
  const todoCalls: Array<{ appId: string; tool: string; input: unknown }> = []
  const client = {
    agent: { listAgents: async () => ({ agents: [] }) },
    workspace: {
      listWorkspaceApps: async () => ({ apps: [{ appId: "app_todo", mcaId: "mca.teros.todo-list", name: "Tasks" }] }),
      transport: { request: async (action: string) => (requests.push(action), {}) },
    },
    channel: { list: async () => ({ channels: [] }) },
  }
  return { requests, todoCalls, client, workspaceId: "ws1" }
})

vi.mock("../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../store/workspaceStore", () => ({
  useWorkspaceStore: (sel: (s: { activeWorkspaceId: string; workspaces: unknown[] }) => unknown) => sel({ activeWorkspaceId: h.workspaceId, workspaces: [] }),
}))
vi.mock("../windows/TodoWindow/data/todoApi", () => ({
  TodoError: class extends Error {},
  callTodo: async (appId: string, tool: string, input: unknown) => {
    h.todoCalls.push({ appId, tool, input })
    return { projects: [{ nodeId: "proj_1", name: "Website", description: "The new site" }] }
  },
}))

describe("@-mentions on the task tree", () => {
  it("lists the project nodes (UTT-REQ-1) of the workspace's tree as projects", async () => {
    const { useAtMention } = await import("./useAtMention")
    const { result } = renderHook(() => useAtMention())
    act(() => result.current.onInputChange("@Web", 4))
    await waitFor(() =>
      expect(result.current.groups.flatMap((g) => g.items).filter((r) => r.type === "project")).toEqual([
        { id: "proj_1", type: "project", name: "Website", subtitle: "The new site" },
      ]),
    )
    expect(h.todoCalls).toEqual([{ appId: "app_todo", tool: "list-projects", input: {} }])
    expect(h.requests.filter((a) => a.startsWith("project.") || a.startsWith("board."))).toEqual([])
  })

  it("keeps the arrow-key selection when the caller writes the filter inline", async () => {
    h.workspaceId = "ws2" // resources are cached per workspace
    h.client.agent.listAgents = async () =>
      ({ agents: [{ agentId: "a1", name: "Iria" }, { agentId: "a2", name: "Irene" }] }) as any
    const { useAtMention } = await import("./useAtMention")
    const { result } = renderHook(() => useAtMention({ resourceFilter: (r) => r.type === "agent" }))
    act(() => result.current.onInputChange("@Ir", 3))
    await waitFor(() => expect(result.current.groups.flatMap((g) => g.items)).toHaveLength(2))
    act(() => void result.current.onKeyDown("ArrowDown"))
    expect(result.current.selectedIndex).toBe(1)
    act(() => result.current.onInputChange("@Ire", 4))
    expect(result.current.selectedIndex).toBe(0)
  })
})
