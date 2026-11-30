/**
 * The navbar always lists the projects (docs/specs/tasks/20261126_task-tree-views.md,
 * UTTV-REQ-9): the list the navbar reads (useProjects) loads without the Tasks
 * window, and after a failed load it loads again when the connection comes
 * back and when the projects section is opened (reloadIfFailed — the navbar
 * calls it when its sidebar or mobile menu opens). The client and the
 * todo-list tool path are mocked; the store is the real one.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/data/projectsReload
 */
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const calls: string[] = []
  const listeners = new Map<string, Set<() => void>>()
  const fail = { projects: 0, apps: 0 }
  const client = {
    on: (ev: string, fn: () => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev)!.add(fn)
    },
    off: (ev: string, fn: () => void) => listeners.get(ev)?.delete(fn),
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: {
      listWorkspaceApps: async (ws: string) => {
        calls.push(`apps:${ws}`)
        if (fail.apps > 0) {
          fail.apps--
          throw new Error("socket not ready")
        }
        return { apps: [{ appId: `app_${ws}`, mcaId: "mca.teros.todo-list" }] }
      },
    },
  }
  return { calls, listeners, fail, client }
})

vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("./todoApi", () => ({
  TodoError: class extends Error {},
  callTodo: async (appId: string, tool: string) => {
    h.calls.push(`${tool}:${appId}`)
    if (tool === "list-projects") {
      if (h.fail.projects > 0) {
        h.fail.projects--
        throw new Error("The Tasks app is waking up")
      }
      return {
        projects: [
          { nodeId: "proj_1", parentId: null, name: "Website", description: "", context: "", project: null, archived: false, archivedAt: null, counts: {}, total: 0, createdAt: 0, updatedAt: 0 },
        ],
      }
    }
    return { tree: [] }
  },
}))

const emit = (ev: string) => act(() => h.listeners.get(ev)?.forEach((fn) => fn()))

beforeEach(() => {
  h.calls.length = 0
  h.fail.projects = 0
  h.fail.apps = 0
})

describe("the navbar's project list", () => {
  it("[UTTV-AC-12] lists the workspace's projects with the Tasks window never opened", async () => {
    const { useProjects } = await import("./useProjects")
    const { result } = renderHook(() => useProjects("ws_a"))
    await waitFor(() => expect(result.current.projects.map((p) => p.name)).toEqual(["Website"]))
    // Only the list: the tree (the Tasks window's read) is never loaded.
    expect(h.calls.filter((c) => c.startsWith("get-tree"))).toEqual([])
  })

  it("[UTTV-AC-13] a failed first load is loaded again when the connection comes back", async () => {
    h.fail.projects = 1
    const { useProjects } = await import("./useProjects")
    const { result } = renderHook(() => useProjects("ws_b"))
    await waitFor(() => expect(h.calls).toContain("list-projects:app_ws_b"))
    await act(async () => {})
    expect(result.current.projects).toEqual([])
    emit("connected")
    await waitFor(() => expect(result.current.projects.map((p) => p.name)).toEqual(["Website"]))
  })

  it("[UTTV-AC-13] a failed first load is loaded again when the projects section is opened, and a loaded list is not reloaded", async () => {
    h.fail.projects = 1
    const { useProjects } = await import("./useProjects")
    const { result } = renderHook(() => useProjects("ws_c"))
    await waitFor(() => expect(h.calls).toContain("list-projects:app_ws_c"))
    await act(async () => {})
    expect(result.current.projects).toEqual([])
    act(() => result.current.reloadIfFailed())
    await waitFor(() => expect(result.current.projects.map((p) => p.name)).toEqual(["Website"]))
    const loads = h.calls.filter((c) => c === "list-projects:app_ws_c").length
    act(() => result.current.reloadIfFailed())
    await act(async () => {})
    expect(h.calls.filter((c) => c === "list-projects:app_ws_c").length).toBe(loads)
  })

  it("[UTTV-AC-13] a failed lookup of the Tasks app is tried again when the projects section is opened", async () => {
    h.fail.apps = 1
    const { useProjects } = await import("./useProjects")
    const { result } = renderHook(() => useProjects("ws_d"))
    await waitFor(() => expect(result.current.appStatus).toBe("error"))
    act(() => result.current.reloadIfFailed())
    await waitFor(() => expect(result.current.projects.map((p) => p.name)).toEqual(["Website"]))
  })
})
