/**
 * The Tasks window (docs/specs/tasks/20261126_tasks-window.md, TASKW): one
 * window with a scope (breadcrumb) and a view (switcher). The todo-list tool
 * path (callTodo) and the client are mocked by an in-memory tree per app; the
 * shared To Do store is the real one.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/scope/tasksWindow
 */
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react"
import { useEffect, useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { STATE_TRANSITIONS } from "../model/states"
import type { NodeKind, NodeState, TreeNode } from "../model/types"

type Row = TreeNode & { context?: string }

const h = vi.hoisted(() => {
  const state = { trees: {} as Record<string, any[]>, seq: 0 }
  const calls: Array<{ appId: string; tool: string; input: Record<string, any> }> = []
  const listeners = new Map<string, Set<(...a: any[]) => void>>()
  const opened: Array<{ type: string; props: Record<string, any>; opts?: unknown }> = []
  const toasts: string[] = []
  const APPS: Record<string, string> = { ws1: "app1", ws2: "app2" }
  const members = [
    { type: "user", id: "u_me", name: "Me" },
    { type: "user", id: "u_other", name: "Marius" },
    { type: "agent", id: "agent_1", name: "Alice" },
    { type: "agent", id: "agent_2", name: "Nira" },
  ]
  const client = {
    on: (ev: string, fn: (...a: any[]) => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev)!.add(fn)
    },
    off: (ev: string, fn: (...a: any[]) => void) => listeners.get(ev)?.delete(fn),
    app: { subscribeTodo: async () => ({ userId: "u_me" }) },
    workspace: {
      listMembers: async () => ({ members }),
      listWorkspaceApps: async (ws: string) => ({ apps: [{ appId: APPS[ws], mcaId: "mca.teros.todo-list" }] }),
    },
  }
  class TodoError extends Error {
    code: string | null
    constructor(message: string, code: string | null) {
      super(message)
      this.code = code
    }
  }
  const tiling = {
    windows: {} as Record<string, any>,
    activeDesktopIndex: 0,
    props: {} as Record<string, Record<string, any>>,
    focused: [] as string[],
    /** The tiling shell re-renders a window when its props change. */
    listeners: new Set<() => void>(),
  }
  return { state, calls, listeners, opened, toasts, client, TodoError, transitions: {} as Record<string, string[]>, tiling }
})

vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../../../cloud/ChannelExtras", () => ({ useChatHeaderExtra: () => null, useConversationMeta: () => ({}), useTaskCardExtra: () => null }))
vi.mock("../../../store/authStore", () => {
  const s = { user: { userId: "u_me" } }
  const useAuthStore: any = (sel?: (x: typeof s) => unknown) => (sel ? sel(s) : s)
  useAuthStore.getState = () => s
  return { useAuthStore }
})
vi.mock("../../../store/tilingStore", () => {
  const api = {
    compactShell: false,
    get windows() {
      return h.tiling.windows
    },
    get activeDesktopIndex() {
      return h.tiling.activeDesktopIndex
    },
    openWindow: (type: string, props: Record<string, any>, opts?: unknown) => {
      h.opened.push({ type, props, opts })
      return "w"
    },
    updateWindowProps: (id: string, props: Record<string, any>) => {
      h.tiling.props[id] = { ...(h.tiling.props[id] ?? {}), ...props }
      if (h.tiling.windows[id]) h.tiling.windows[id].props = { ...h.tiling.windows[id].props, ...props }
      for (const fn of h.tiling.listeners) fn()
    },
    focusWindow: (id: string) => h.tiling.focused.push(id),
    pinWindow: () => {},
    closeWindow: () => {},
    replaceWindow: () => {},
  }
  const useTilingStore: any = (sel?: (s: typeof api) => unknown) => (sel ? sel(api) : api)
  useTilingStore.getState = () => api
  return { useTilingStore }
})
vi.mock("../data/todoApi", () => ({
  TodoError: h.TodoError,
  callTodo: async (appId: string, tool: string, input: Record<string, any> = {}) => {
    h.calls.push({ appId, tool, input })
    const tree = (h.state.trees[appId] ??= [])
    const find = (id: string) => tree.find((n) => n.nodeId === id)
    switch (tool) {
      case "get-tree":
        return { tree: tree.map((n) => ({ ...n })) }
      case "get-node": {
        const n = find(input.nodeId)
        if (!n) throw new h.TodoError("Node not found", "NOT_FOUND")
        return {
          node: {
            ...n, instructions: "", allowedTransitions: [], input: null, output: null, assignedAt: null, log: [], createdAt: 0, updatedAt: 0,
            context: n.kind === "project" ? (n.context ?? "") : null,
          },
        }
      }
      case "list-projects":
        return {
          projects: tree
            .filter((n) => n.kind === "project")
            .map((n) => {
              const below = (id: string): any[] => tree.filter((k) => k.parentId === id).flatMap((k) => [k, ...below(k.nodeId)])
              const tasks = below(n.nodeId).filter((k) => k.kind === "task" && !k.archived)
              const counts: Record<string, number> = { planning: 0, pending: 0, working: 0, blocked: 0, review: 0, done: 0, cancelled: 0 }
              for (const k of tasks) counts[k.state]++
              return {
                nodeId: n.nodeId, parentId: n.parentId, name: n.text, description: n.description, context: n.context ?? "", project: null,
                archived: !!n.archived, archivedAt: null, counts, total: tasks.length, createdAt: 0, updatedAt: 0,
              }
            }),
        }
      case "get-project-activity":
        if (!find(input.projectId)) throw new h.TodoError("Node not found", "NOT_FOUND")
        return { project: { nodeId: input.projectId, name: find(input.projectId).text }, events: [], daily: [] }
      case "get-day":
        return { day: input.day, today: input.today, tasks: tree.filter((n) => n.plannedFor === input.day).map((n) => ({ ...n, path: [] })), overdue: [], unplanned: [] }
      case "set-state": {
        const n = find(input.nodeId)
        if (!h.transitions[n.state].includes(input.state))
          throw new h.TodoError(`Cannot move a task from "${n.state}" to "${input.state}".`, "INVALID_TRANSITION")
        if (input.state === "blocked" && !input.reason) throw new h.TodoError("A blocked task needs a reason.", "REASON_REQUIRED")
        // APO-REQ-2: a person's move of an agent's pending task to working leaves it pending.
        if (n.state === "pending" && input.state === "working" && n.assignee?.kind === "agent") return { node: n }
        n.state = input.state
        n.blockedReason = input.state === "blocked" ? input.reason : null
        return { node: n }
      }
      case "add-node": {
        const kind = input.kind ?? "task"
        const node = {
          nodeId: `new${++h.state.seq}`, parentId: input.parentId ?? null, text: input.text, description: input.description ?? "", kind,
          state: kind === "task" ? (input.state ?? "planning") : null, blockedReason: null, completed: false, collapsed: false,
          position: tree.filter((n) => n.parentId === (input.parentId ?? null)).length, progress: null, reportedProgress: null,
          hasInput: false, hasOutput: false, plannedFor: null, dayOrder: null, plannedTime: null, assignee: null, project: null, tags: [],
          childCount: 0, completedChildren: 0, ...(kind === "project" ? { context: input.context ?? "" } : {}),
        }
        tree.push(node)
        return { node }
      }
      case "set-kind": {
        const n = find(input.nodeId)
        n.kind = input.kind
        if (input.kind === "project") n.context = ""
        else delete n.context
        return { node: n }
      }
      case "toggle-complete": {
        const mark = (id: string) => {
          const n = find(id)
          if (n.kind === "task") n.state = "done"
          for (const kid of tree.filter((k) => k.parentId === id)) mark(kid.nodeId)
        }
        mark(input.nodeId)
        return { node: find(input.nodeId) }
      }
      case "update-node": {
        const n = find(input.nodeId)
        for (const k of ["text", "description", "context"]) if (input[k] !== undefined) n[k] = input[k]
        return { node: n }
      }
      default:
        return {}
    }
  },
}))

let pos = 0
function node(nodeId: string, parentId: string | null, kind: NodeKind, extra: Partial<Row> = {}): Row {
  return {
    nodeId, parentId, text: nodeId, description: "", kind, state: kind === "task" ? "pending" : null, blockedReason: null, blockedFrom: null,
    completed: false, collapsed: false, position: pos++, progress: null, reportedProgress: null, hasInput: false, hasOutput: false,
    plannedFor: null, dayOrder: null, plannedTime: null, assignee: null, reviewer: null, project: null, tags: [], childCount: 0,
    completedChildren: 0, ...extra,
  }
}
const task = (id: string, parentId: string | null, state: NodeState, extra: Partial<Row> = {}) => node(id, parentId, "task", { state, ...extra })
const me = { kind: "user" as const, id: "u_me" }
const other = { kind: "user" as const, id: "u_other" }
const alice = { kind: "agent" as const, id: "agent_1" }
const website = { nodeId: "proj_1", name: "Website" }

/** A section with a project, its tasks, a nested section, and a task at the root. */
function workspaceTree(): Row[] {
  return [
    node("s_product", null, "group", { text: "Product" }),
    node("proj_1", "s_product", "project", { text: "Website", description: "The new site", context: "Use British English." }),
    task("t_plan", "proj_1", "planning", { text: "Plan the launch", project: website }),
    task("t_pend", "proj_1", "pending", { text: "Write the copy", project: website }),
    node("g_design", "proj_1", "group", { text: "Design", project: website }),
    task("t_nested", "g_design", "pending", { text: "Draw the hero", assignee: alice, project: website }),
    task("t_work", "proj_1", "working", { text: "Build the page", assignee: alice, project: website }),
    task("t_rev", "proj_1", "review", { text: "Check the links", project: website }),
    task("t_done", "proj_1", "done", { text: "Buy the domain", project: website }),
    task("t_root", null, "pending", { text: "Renew the domain" }),
  ]
}

const en = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { lng: "en-US", ...opts }) as string

let winSeq = 0
async function renderTasks(props: Record<string, unknown> = {}, windowId = `w_tasks${++winSeq}`) {
  const { TodoWindowContent } = await import("../TodoWindowContent")
  const r = renderWithTamagui(<TodoWindowContent windowId={windowId} workspaceId="ws1" {...props} />)
  await waitFor(() => expect(r.getByTestId("tasks-views")).toBeTruthy())
  return r
}
const tabs = (r: { getByTestId: (id: string) => HTMLElement }) =>
  Array.from(r.getByTestId("tasks-views").querySelectorAll('[role="tab"]')).map((el) => ({ label: el.textContent }))
const shownView = (r: { container: HTMLElement }) =>
  r.container.querySelector('[data-testid^="tasks-view-"]')?.getAttribute("data-testid")?.replace("tasks-view-", "")
const crumbs = (r: { getByTestId: (id: string) => HTMLElement }) =>
  Array.from(r.getByTestId("tasks-crumbs").querySelectorAll('[role="link"]')).map((el) => el.textContent)
const pickView = (r: { getByTestId: (id: string) => HTMLElement }, label: string) =>
  fireEvent.click(Array.from(r.getByTestId("tasks-views").querySelectorAll('[role="tab"]')).find((el) => el.textContent === label)!)

beforeEach(async () => {
  cleanup()
  Object.assign(h.transitions, STATE_TRANSITIONS)
  h.calls.length = 0
  h.opened.length = 0
  h.toasts.length = 0
  h.tiling.windows = {}
  h.tiling.props = {}
  h.tiling.focused = []
  h.tiling.listeners.clear()
  globalThis.localStorage?.clear()
  pos = 0
  h.state.trees = { app1: workspaceTree(), app2: [node("proj_other", null, "project", { text: "Other workspace project" })] }
  const { loadTree, loadProjects, setLastOpened } = await import("../data/todoStore")
  setLastOpened("app1", null)
  await act(async () => {
    await Promise.all([loadTree("app1"), loadTree("app2"), loadProjects("app1"), loadProjects("app2")])
  })
  h.calls.length = 0
})

describe("scope and view", () => {
  it("[TASKW-AC-1] opening Tasks shows the workspace on For you, the breadcrumb shows the workspace only", async () => {
    const r = await renderTasks()
    expect(shownView(r)).toBe("forYou")
    expect(crumbs(r)).toEqual([en("tasks.workspace")])
  })

  it("[TASKW-AC-2] the workspace offers For you, Today, Projects and Tree; a project Summary, Board and Tree; a section Board and Tree", async () => {
    const labels = (r: Parameters<typeof tabs>[0]) => tabs(r).map((x) => x.label)
    const ws = await renderTasks()
    expect(labels(ws)).toEqual(["forYou", "today", "projects", "tree"].map((v) => en(`tasks.view.${v}`)))
    cleanup()
    const project = await renderTasks({ scopeId: "proj_1" })
    expect(labels(project)).toEqual(["summary", "board", "tree"].map((v) => en(`tasks.view.${v}`)))
    expect(crumbs(project)).toEqual([en("tasks.workspace"), "Product", "◆ Website"])
    cleanup()
    const section = await renderTasks({ scopeId: "g_design" })
    expect(labels(section)).toEqual(["board", "tree"].map((v) => en(`tasks.view.${v}`)))
    expect(crumbs(section)).toEqual([en("tasks.workspace"), "Product", "◆ Website", "Design"])
  })

  it("[TASKW-AC-2] a breadcrumb element changes the scope in the same window, and no Board of the workspace is offered", async () => {
    const r = await renderTasks({ scopeId: "g_design" })
    fireEvent.click(r.getByTestId("tasks-crumb-s_product"))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product"]))
    expect(shownView(r)).toBe("board")
    fireEvent.click(r.getByTestId("tasks-crumb-workspace"))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace")]))
    expect(tabs(r).map((x) => x.label)).not.toContain(en("tasks.view.board"))
    expect(h.opened).toEqual([])
  })

  it("[TASKW-AC-4] a project last seen on Tree opens on Tree the next time", async () => {
    const first = await renderTasks({ scopeId: "proj_1" })
    expect(shownView(first)).toBe("summary")
    pickView(first, en("tasks.view.tree"))
    await waitFor(() => expect(shownView(first)).toBe("tree"))
    cleanup()
    const again = await renderTasks({ scopeId: "proj_1" })
    expect(shownView(again)).toBe("tree")
    // The workspace always opens on For you.
    cleanup()
    const ws = await renderTasks({})
    expect(shownView(ws)).toBe("forYou")
  })
})

const cardsIn = (root: HTMLElement, state: string) =>
  Array.from(root.querySelectorAll(`[data-testid="board-column-${state}"] [data-testid^="task-card-"]`))
    .map((el) => el.getAttribute("data-testid")!)
    .filter((id) => !id.startsWith("task-card-path-") && !id.startsWith("task-card-dep-lock-") && !id.startsWith("task-card-agent-hours-"))
    .map((id) => id.replace("task-card-", ""))
const reload = async () => {
  const { loadTree, loadProjects } = await import("../data/todoStore")
  await act(async () => {
    await Promise.all([loadTree("app1"), loadProjects("app1")])
  })
}

describe("the views", () => {
  it("[TASKW-AC-3] from Projects, choosing a project shows it on Summary in the same window; Back returns to Projects; no window opens", async () => {
    const r = await renderTasks({ view: "projects" })
    fireEvent.click(await waitFor(() => r.getByTestId("project-card-proj_1")))
    await waitFor(() => expect(shownView(r)).toBe("summary"))
    expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"])
    await waitFor(() => expect(r.getByTestId("summary-text").textContent).toBe("Website"))
    fireEvent.click(r.getByLabelText(en("tasks.back")))
    await waitFor(() => expect(shownView(r)).toBe("projects"))
    expect(crumbs(r)).toEqual([en("tasks.workspace")])
    expect(h.opened).toEqual([])
  })

  it("[TASKW-AC-5] For you: asking you, waiting for your review and your own open tasks, each with its project", async () => {
    h.state.trees.app1.push(
      task("fy_block_me", "proj_1", "blocked", { text: "Blocked, I review", reviewer: me, assignee: other, project: website }),
      task("fy_block_agent", "proj_1", "blocked", { text: "Blocked agent, no reviewer", assignee: alice, project: website }),
      task("fy_block_other", "proj_1", "blocked", { text: "Blocked, someone else reviews", reviewer: other, assignee: alice, project: website }),
      task("fy_review", "proj_1", "review", { text: "Review for me", reviewer: me, assignee: other, project: website }),
      task("fy_mine_pending", null, "pending", { text: "My pending task", assignee: me }),
      task("fy_mine_done", null, "done", { text: "My done task", assignee: me }),
      task("fy_mine_archived", null, "pending", { text: "My archived task", assignee: me, archived: true }),
    )
    await reload()
    const r = await renderTasks()
    const ids = (group: string) =>
      Array.from(r.getByTestId(`for-you-${group}`).querySelectorAll('[data-testid^="task-line-"]')).map((el) => el.getAttribute("data-testid")!.replace("task-line-", ""))
    await waitFor(() => expect(ids("asking")).toEqual(["fy_block_me", "fy_block_agent"]))
    expect(ids("review")).toEqual(["fy_review"])
    expect(ids("mine")).toEqual(["fy_mine_pending"])
    expect(r.getByTestId("task-line-fy_review").textContent).toContain("◆ Website")
  })

  it("[TASKW-AC-6] Today shows the plan of the day and Team now with an agent's working task; the autoplay chip is in Today and in no other view", async () => {
    const { todayIso } = await import("../model/days")
    h.state.trees.app1.find((n) => n.nodeId === "t_pend").plannedFor = todayIso()
    const r = await renderTasks({ view: "today" })
    await waitFor(() => expect(r.getByText("Write the copy")).toBeTruthy())
    await waitFor(() => expect(r.getByTestId("team-now-agent_1").textContent).toContain("Build the page"))
    expect(r.getByTestId("team-now-agent_2").textContent).toContain(en("tasks.today.free"))
    expect(r.getByTestId("todo-autoplay-chip")).toBeTruthy()
    for (const v of ["forYou", "projects", "tree"]) {
      pickView(r, en(`tasks.view.${v}`))
      await waitFor(() => expect(shownView(r)).toBe(v))
      expect(r.queryByTestId("todo-autoplay-chip")).toBeNull()
    }
    cleanup()
    for (const scopeId of ["proj_1", "g_design"]) {
      const s = await renderTasks({ scopeId })
      for (const v of scopeId === "proj_1" ? ["summary", "board", "tree"] : ["board", "tree"]) {
        pickView(s, en(`tasks.view.${v}`))
        await waitFor(() => expect(shownView(s)).toBe(v))
        expect(s.queryByTestId("todo-autoplay-chip")).toBeNull()
      }
      cleanup()
    }
  })

  it("[TASKW-AC-7] Projects shows active projects as cards and archived ones in a closed group; New project creates a project node at the root", async () => {
    h.state.trees.app1.push(
      node("proj_nested", "proj_1", "project", { text: "Nested project" }),
      node("proj_old", null, "project", { text: "Retired project", archived: true }),
    )
    await reload()
    const r = await renderTasks({ view: "projects" })
    await waitFor(() => expect(r.getByTestId("project-card-proj_nested")).toBeTruthy())
    const card = r.getByTestId("project-card-proj_1")
    expect(card.textContent).toContain("Website")
    expect(card.textContent).toContain("The new site")
    // 1 done of its 6 tasks (nested ones included), five states present, nothing blocked.
    expect(card.textContent).toContain(en("tasks.projects.done", { percent: 17 }))
    expect(r.getByTestId("project-card-bar-proj_1").children.length).toBe(5)
    expect(r.getByTestId("projects-active").textContent).not.toContain("Retired project")
    expect(r.queryByTestId("project-card-proj_old")).toBeNull()
    fireEvent.click(r.getByTestId("projects-archived-toggle"))
    await waitFor(() => expect(r.getByTestId("project-card-proj_old")).toBeTruthy())
    expect(r.queryByText("Other workspace project")).toBeNull()

    fireEvent.click(r.getByText(en("tasks.projects.new")))
    fireEvent.change(r.getByTestId("projects-new-name"), { target: { value: "Newsletter" } })
    fireEvent.click(r.getByText(en("tasks.projects.create")))
    await waitFor(() => expect(h.calls.find((c) => c.tool === "add-node")?.input).toEqual({ kind: "project", text: "Newsletter" }))
    expect(h.state.trees.app1.find((n) => n.text === "Newsletter")).toMatchObject({ kind: "project", parentId: null })
    await waitFor(() => expect(r.getByTestId("projects-active").textContent).toContain("Newsletter"))
  })

  it("[TASKW-AC-8] in Tree, Open on a section shows it on Board; the add menu creates a project", async () => {
    const r = await renderTasks({ scopeId: "proj_1", view: "tree" })
    await waitFor(() => expect(r.getByTestId("tree-open-g_design")).toBeTruthy())
    // The tree is rooted at the scope: the project's children, not the workspace.
    expect(r.container.querySelector('[role="treeitem"][aria-label^="Renew the domain"]')).toBeNull()
    fireEvent.click(r.getByTestId("tree-open-g_design"))
    await waitFor(() => expect(shownView(r)).toBe("board"))
    expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website", "Design"])
    expect(h.opened).toEqual([])

    pickView(r, en("tasks.view.tree"))
    await waitFor(() => expect(shownView(r)).toBe("tree"))
    fireEvent.click(r.getByLabelText(en("todo.newTask")))
    fireEvent.click(await waitFor(() => r.getByText(en("todo.add.menuProject"))))
    await waitFor(() =>
      expect(h.calls.find((c) => c.tool === "add-node")?.input).toEqual({ parentId: "g_design", text: en("todo.add.newProject"), kind: "project" }),
    )
  })

  it("[TASKW-AC-8] converting a section to a project and back keeps its children", async () => {
    const { TodoNodeWindowContent } = await import("../node/TodoNodeWindowContent")
    const kids = () => h.state.trees.app1.filter((n) => n.parentId === "g_design").map((n) => n.nodeId)
    const d = renderWithTamagui(<TodoNodeWindowContent workspaceId="ws1" appId="app1" nodeId="g_design" />)
    fireEvent.click(await waitFor(() => d.getByLabelText(en("todo.more.label"))))
    fireEvent.click(d.getByText(en("todo.more.toProject")))
    await waitFor(() => expect(h.state.trees.app1.find((n) => n.nodeId === "g_design").kind).toBe("project"))
    expect(kids()).toEqual(["t_nested"])
    await waitFor(() => expect(d.queryByText(en("todo.more.toProject"))).toBeNull())
    fireEvent.click(d.getByLabelText(en("todo.more.label")))
    fireEvent.click(await waitFor(() => d.getByText(en("todo.more.toGroup"))))
    await waitFor(() => expect(h.state.trees.app1.find((n) => n.nodeId === "g_design").kind).toBe("group"))
    expect(kids()).toEqual(["t_nested"])
  })

  it("[TASKW-AC-9] the Board of a section shows its tasks at every depth; Planning and Pending offer +, the other columns do not", async () => {
    h.state.trees.app1.push(
      node("g_sub", "g_design", "group", { text: "Sub" }),
      task("t_deep", "g_sub", "working", { text: "Deep task" }),
    )
    await reload()
    const r = await renderTasks({ scopeId: "g_design" })
    await waitFor(() => expect(shownView(r)).toBe("board"))
    await waitFor(() => expect(cardsIn(r.container, "pending")).toEqual(["t_nested"]))
    expect(cardsIn(r.container, "working")).toEqual(["t_deep"])
    for (const s of ["planning", "pending"]) expect(r.getByTestId(`board-add-task-${s}`)).toBeTruthy()
    for (const s of ["working", "blocked", "review", "done"]) expect(r.queryByTestId(`board-add-task-${s}`)).toBeNull()
    fireEvent.click(r.getByTestId("board-add-task-pending"))
    fireEvent.change(r.getByTestId("board-new-task-input-pending"), { target: { value: "From the column" } })
    fireEvent.click(r.getByText(en("board.createTask")))
    // Created in that column's state, in the section.
    await waitFor(() =>
      expect(h.calls.find((c) => c.tool === "add-node")?.input).toEqual({ parentId: "g_design", text: "From the column", kind: "task", state: "pending" }),
    )
  })

  it("[TASKW-AC-10] in Summary, editing the context and reopening the project shows the new text", async () => {
    const r = await renderTasks({ scopeId: "proj_1" })
    fireEvent.click(await waitFor(() => r.getByTestId("summary-context")))
    const field = r.getByTestId("summary-context-input")
    fireEvent.change(field, { target: { value: "Use American English." } })
    fireEvent.blur(field)
    await waitFor(() =>
      expect(h.calls.filter((c) => c.tool === "update-node").map((c) => c.input)).toEqual([{ nodeId: "proj_1", context: "Use American English." }]),
    )
    cleanup()
    const again = await renderTasks({ scopeId: "proj_1" })
    await waitFor(() => expect(again.getByTestId("summary-context").textContent).toBe("Use American English."))

    // The name and the description edit in place too.
    fireEvent.click(again.getByTestId("summary-text"))
    fireEvent.change(again.getByTestId("summary-text-input"), { target: { value: "Web site" } })
    fireEvent.blur(again.getByTestId("summary-text-input"))
    await waitFor(() => expect(h.state.trees.app1.find((n) => n.nodeId === "proj_1").text).toBe("Web site"))
    fireEvent.click(again.getByTestId("summary-description"))
    fireEvent.change(again.getByTestId("summary-description-input"), { target: { value: "The newer site" } })
    fireEvent.blur(again.getByTestId("summary-description-input"))
    await waitFor(() => expect(h.state.trees.app1.find((n) => n.nodeId === "proj_1").description).toBe("The newer site"))
  })
})

/** Lay the window out at a width (RN-web's onLayout handler on the window's root). */
function layoutAt(r: { getByTestId: (id: string) => HTMLElement }, width: number) {
  const el = r.getByTestId("tasks-window") as HTMLElement & { __reactLayoutHandler?: (e: unknown) => void }
  act(() => el.__reactLayoutHandler?.({ nativeEvent: { layout: { x: 0, y: 0, width, height: 700 } } }))
}

describe("the task panel", () => {
  it("[TASKW-AC-11] choosing a task in Board opens the panel with its project on top; choosing the project changes the scope; pinning opens a todo-node tab", async () => {
    const r = await renderTasks({ scopeId: "g_design" })
    layoutAt(r, 1200)
    fireEvent.click(await waitFor(() => r.getByTestId("task-card-t_nested")))
    const panel = await waitFor(() => r.getByTestId("task-panel"))
    expect(r.getByTestId("task-panel-project").textContent).toBe("◆ Website")
    // The task window's own content and actions.
    await waitFor(() => expect(panel.querySelector('[data-testid="todo-action-bar"]')).toBeTruthy())
    expect(h.opened).toEqual([])
    // Beside the view, not over it.
    expect(r.getByTestId("tasks-view-board")).toBeTruthy()

    fireEvent.click(r.getByTestId("task-panel-project"))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    expect(shownView(r)).toBe("summary")

    fireEvent.click(r.getByLabelText(en("tasks.panel.pin")))
    expect(h.opened).toEqual([
      { type: "todo-node", props: { workspaceId: "ws1", appId: "app1", nodeId: "t_nested" }, opts: { preview: true, pin: true, sourceWindowId: expect.any(String) } },
    ])
    await waitFor(() => expect(r.queryByTestId("task-panel")).toBeNull())
  })

  it("[TASKW-AC-11] a task chosen in For you, Today, Tree or Summary opens in the same panel", async () => {
    h.state.trees.app1.find((n) => n.nodeId === "t_pend").assignee = me
    await reload()
    const r = await renderTasks()
    layoutAt(r, 1200)
    fireEvent.click(await waitFor(() => r.getByTestId("task-line-t_pend")))
    await waitFor(() => expect(r.getByTestId("task-panel")).toBeTruthy())
    fireEvent.click(r.getByLabelText(en("tasks.panel.close")))
    await waitFor(() => expect(r.queryByTestId("task-panel")).toBeNull())
    pickView(r, en("tasks.view.tree"))
    const row = await waitFor(() => r.container.querySelector('[role="treeitem"][aria-label^="Renew the domain"]') as HTMLElement)
    fireEvent.click(row)
    await waitFor(() => expect(r.getByTestId("task-panel").textContent).toContain("Renew the domain"))
    expect(r.getByTestId("task-panel").textContent).toContain(en("tasks.panel.noProject"))
    expect(h.opened).toEqual([])
  })

  it("[TASKW-AC-12] at 600 px the panel covers the window and Back returns to the view", async () => {
    const r = await renderTasks({ scopeId: "proj_1", view: "board" })
    layoutAt(r, 600)
    fireEvent.click(await waitFor(() => r.getByTestId("task-card-t_work")))
    const panel = await waitFor(() => r.getByTestId("task-panel"))
    // Covers the whole window: absolutely placed over the bar and the view.
    expect(panel.style.position).toBe("absolute")
    expect([panel.style.left, panel.style.right, panel.style.top, panel.style.bottom]).toEqual(["0px", "0px", "0px", "0px"])
    expect(r.getByTestId("task-panel-back").textContent).toBe(`← ${en("tasks.view.board")}`)
    fireEvent.click(r.getByTestId("task-panel-back"))
    await waitFor(() => expect(r.queryByTestId("task-panel")).toBeNull())
    expect(shownView(r)).toBe("board")
    // Wide again: beside the view.
    layoutAt(r, 1000)
    fireEvent.click(r.getByTestId("task-card-t_work"))
    await waitFor(() => expect(r.getByTestId("task-panel").style.position).not.toBe("absolute"))
  })
})

function dropOn(column: HTMLElement, nodeId: string) {
  const e = new Event("drop", { bubbles: true, cancelable: true })
  Object.assign(e, { dataTransfer: { getData: () => nodeId } })
  act(() => {
    column.dispatchEvent(e)
  })
}

describe("one gesture, one effect", () => {
  const question = en("todo.complete.openChildren", { count: 1, list: "Child at work" })
  const writes = () => h.calls.filter((c) => ["set-state", "toggle-complete"].includes(c.tool)).map((c) => [c.tool, c.input])

  it("[TASKW-AC-22] completing a task with an open child asks the same question from Tree, Board, For you and the panel", async () => {
    h.state.trees.app1.push(task("t_child", "t_pend", "working", { text: "Child at work", project: website }))
    h.state.trees.app1.find((n) => n.nodeId === "t_pend").assignee = me
    await reload()
    const cancelIn = (root: HTMLElement) => fireEvent.click(Array.from(root.querySelectorAll("[role=button]")).find((b) => b.textContent === en("todo.complete.cancel"))!)

    // Tree: the row's complete action.
    const tree = await renderTasks({ scopeId: "proj_1", view: "tree" })
    fireEvent.click(await waitFor(() => tree.getByLabelText(en("tasks.complete", { title: "Write the copy" }))))
    expect((await waitFor(() => tree.getByTestId("task-question"))).textContent).toContain(question)
    cancelIn(tree.getByTestId("task-question"))
    expect(tree.queryByTestId("task-question")).toBeNull()

    // Board: a drop on Done.
    pickView(tree, en("tasks.view.board"))
    dropOn(await waitFor(() => tree.getByTestId("board-column-done")), "t_pend")
    expect(tree.getByTestId("task-question").textContent).toContain(question)
    cancelIn(tree.getByTestId("task-question"))
    cleanup()

    // For you: the row's complete action.
    const fy = await renderTasks()
    layoutAt(fy, 1200)
    fireEvent.click(await waitFor(() => fy.getByLabelText(en("tasks.complete", { title: "Write the copy" }))))
    expect(fy.getByTestId("task-question").textContent).toContain(question)
    cancelIn(fy.getByTestId("task-question"))

    // The panel: its action bar's Complete asks in the detail's header.
    fireEvent.click(fy.getByTestId("task-line-t_pend"))
    const panel = await waitFor(() => fy.getByTestId("task-panel"))
    fireEvent.click(await waitFor(() => Array.from(panel.querySelectorAll("[role=button]")).find((b) => b.textContent === en("todo.verb.pending_done"))!))
    await waitFor(() => expect(panel.textContent).toContain(question))
    expect(writes()).toEqual([])

    // Answering is the same write wherever it is asked: only this one → set-state done.
    fireEvent.click(Array.from(panel.querySelectorAll("[role=button]")).find((b) => b.textContent === en("todo.complete.onlyThis"))!)
    await waitFor(() => expect(writes()).toEqual([["set-state", { nodeId: "t_pend", state: "done" }]]))
  })

  it("[APO-AC-2] dropping an agent's pending card on Working is a plain set-state the backend leaves pending; the panel offers no Start", async () => {
    h.state.trees.app1.push(task("t_agent2", "proj_1", "pending", { text: "Second agent task", assignee: alice, project: website }))
    await reload()
    const r = await renderTasks({ scopeId: "proj_1", view: "board" })
    layoutAt(r, 1200)
    dropOn(await waitFor(() => r.getByTestId("board-column-working")), "t_agent2")
    await waitFor(() => expect(writes()).toEqual([["set-state", { nodeId: "t_agent2", state: "working" }]]))
    expect(r.queryByTestId("task-question")).toBeNull()
    await waitFor(() => expect(cardsIn(r.container, "pending")).toContain("t_agent2"))
    expect(h.calls.some((c) => c.tool === "start-node")).toBe(false)

    h.calls.length = 0
    fireEvent.click(r.getByTestId("task-card-t_nested"))
    const panel = await waitFor(() => r.getByTestId("task-panel"))
    await waitFor(() => expect(Array.from(panel.querySelectorAll("[role=button]")).some((b) => b.textContent === en("todo.verb.pending_done"))).toBe(true))
    expect(Array.from(panel.querySelectorAll("[role=button]")).some((b) => b.textContent === en("todo.verb.pending_working"))).toBe(false)
    expect(writes()).toEqual([])
  })

  it("[TASKW-AC-22] moving a blocked card to Working asks for the reply, sent with the move", async () => {
    h.state.trees.app1.push(task("t_blk", "proj_1", "blocked", { text: "Waiting on access", blockedReason: "Need sudo", blockedFrom: "working", project: website }))
    await reload()
    const r = await renderTasks({ scopeId: "proj_1", view: "board" })
    dropOn(await waitFor(() => r.getByTestId("board-column-working")), "t_blk")
    const q = await waitFor(() => r.getByTestId("task-question"))
    expect(q.textContent).toContain("Need sudo")
    expect(writes()).toEqual([])
    fireEvent.change(r.getByPlaceholderText(en("todo.blocked.replyPlaceholder")), { target: { value: "Done, you have it" } })
    fireEvent.click(Array.from(q.querySelectorAll("[role=button]")).find((b) => b.textContent === en("todo.blocked.reply"))!)
    await waitFor(() => expect(writes()).toEqual([["set-state", { nodeId: "t_blk", state: "working", reply: "Done, you have it" }]]))
  })

  it("[TASKW-AC-22] a new task starts in planning from the tree, and in the column's state from the Board", async () => {
    const r = await renderTasks({ scopeId: "proj_1", view: "board" })
    fireEvent.click(await waitFor(() => r.getByTestId("board-add-task-planning")))
    fireEvent.change(r.getByTestId("board-new-task-input-planning"), { target: { value: "Planned from the board" } })
    fireEvent.click(r.getByText(en("board.createTask")))
    await waitFor(() =>
      expect(h.calls.filter((c) => c.tool === "add-node").map((c) => c.input)).toEqual([
        { parentId: "proj_1", text: "Planned from the board", kind: "task", state: "planning" },
      ]),
    )

    h.calls.length = 0
    pickView(r, en("tasks.view.tree"))
    fireEvent.click(await waitFor(() => r.getByLabelText(en("todo.newTask"))))
    fireEvent.click(await waitFor(() => r.getByText(en("todo.add.menuTask"))))
    const input = await waitFor(() => r.getByPlaceholderText(en("todo.add.placeholder")))
    fireEvent.change(input, { target: { value: "From the tree" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() =>
      expect(h.calls.filter((c) => c.tool === "add-node").map((c) => c.input)).toEqual([
        { parentId: "proj_1", text: "From the tree", kind: "task", state: "planning" },
      ]),
    )
  })
})

describe("ways in and one automatic archive", () => {
  it("[TASKW-AC-14] choosing a project while a Tasks window of the workspace is open shows it in that window; no second Tasks window", async () => {
    const { openTasks } = await import("./openTasks")
    const { TodoWindowContent } = await import("../TodoWindowContent")
    h.tiling.windows = { w_open: { id: "w_open", type: "todo", props: { workspaceId: "ws1" }, desktopIndex: 0 } }
    // The tiling shell hands the window its current props.
    let refresh = () => {}
    function Shell() {
      const [props, setProps] = useState(h.tiling.windows.w_open.props)
      refresh = () => setProps({ ...h.tiling.windows.w_open.props })
      return <TodoWindowContent windowId="w_open" {...props} />
    }
    const r = renderWithTamagui(<Shell />)
    await waitFor(() => expect(shownView(r)).toBe("forYou"))

    // The navbar's project entry (Navbar → openTasks).
    openTasks("ws1", { scopeId: "proj_1" })
    act(() => refresh())
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    expect(shownView(r)).toBe("summary")
    expect(h.tiling.focused).toEqual(["w_open"])
    expect(h.opened).toEqual([])
    // Back returns to where the window stood.
    fireEvent.click(r.getByLabelText(en("tasks.back")))
    await waitFor(() => expect(shownView(r)).toBe("forYou"))

    // Another workspace's project opens its own Tasks window.
    openTasks("ws2", { scopeId: "proj_other" })
    expect(h.opened).toEqual([{ type: "todo", props: { workspaceId: "ws2", scopeId: "proj_other" }, opts: false }])
  })

  it("[TASKW-AC-16] the tree's settings menu has no automatic-archive option", async () => {
    const r = await renderTasks({ view: "tree" })
    fireEvent.click(await waitFor(() => r.getByLabelText(en("todo.settings.label"))))
    const menu = await waitFor(() => r.getByText(en("todo.settings.archiveFinished")))
    const box = menu.closest('[role="menu"]') ?? r.container
    expect(box.textContent).toContain(en("todo.settings.hideFinished"))
    expect(box.textContent).not.toMatch(/auto/i)
    // The tree loads and refreshes without ever archiving on its own.
    expect(h.calls.filter((c) => c.tool === "archive-finished")).toEqual([])
  })
})

describe("the window becomes what it shows", () => {
  /**
   * A docked Tasks window as the tiling shell renders it: its content gets the
   * window's current props, re-rendered when they change. `sleep` unmounts the
   * content as a hibernated tab (TABH) does, `wake` mounts it again.
   */
  async function dock(id: string, props: Record<string, any>) {
    const { TodoWindowContent } = await import("../TodoWindowContent")
    h.tiling.windows[id] = { id, type: "todo", props, desktopIndex: 0 }
    let setMounted: (v: boolean) => void = () => {}
    function Shell() {
      const [, bump] = useState(0)
      const [mounted, set] = useState(true)
      setMounted = set
      useEffect(() => {
        const fn = () => bump((n) => n + 1)
        h.tiling.listeners.add(fn)
        return () => {
          h.tiling.listeners.delete(fn)
        }
      }, [])
      return mounted ? <TodoWindowContent windowId={id} {...h.tiling.windows[id].props} /> : null
    }
    const r = renderWithTamagui(<Shell />)
    await waitFor(() => expect(r.getByTestId("tasks-views")).toBeTruthy())
    return { r, sleep: () => act(() => setMounted(false)), wake: () => act(() => setMounted(true)) }
  }

  /**
   * Reload the page: the layout keeps what the definition serializes, as JSON;
   * nothing held in memory survives. The restored window mounts under a fresh
   * id so the old one's in-memory history cannot leak in.
   */
  async function reloadPage(id: string) {
    const { todoWindowDefinition } = await import("../definition")
    const saved = JSON.parse(JSON.stringify(todoWindowDefinition.serialize!(h.tiling.windows[id].props)))
    cleanup()
    return dock(`${id}_reloaded${++winSeq}`, saved)
  }

  it("[TASKW-AC-17] with a project open on Board, reloading the page shows the same project on Board", async () => {
    const { r } = await dock("w_place", { workspaceId: "ws1" })
    pickView(r, en("tasks.view.projects"))
    fireEvent.click(await waitFor(() => r.getByText("Website")))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    pickView(r, en("tasks.view.board"))
    await waitFor(() => expect(shownView(r)).toBe("board"))

    const again = await reloadPage("w_place")
    await waitFor(() => expect(crumbs(again.r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    expect(shownView(again.r)).toBe("board")
  })

  it("[TASKW-AC-17] with the workspace on Projects, reloading the page shows Projects", async () => {
    const { r } = await dock("w_place", { workspaceId: "ws1", scopeId: "proj_1" })
    fireEvent.click(r.getByTestId("tasks-crumb-workspace"))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace")]))
    pickView(r, en("tasks.view.projects"))
    await waitFor(() => expect(shownView(r)).toBe("projects"))

    const again = await reloadPage("w_place")
    expect(crumbs(again.r)).toEqual([en("tasks.workspace")])
    expect(shownView(again.r)).toBe("projects")
  })

  it("[TASKW-AC-18] a project opened from the navbar, left for the workspace with the breadcrumb: reloading shows the workspace", async () => {
    const { openTasks } = await import("./openTasks")
    const { r } = await dock("w_nav", { workspaceId: "ws1" })
    act(() => openTasks("ws1", { scopeId: "proj_1" }))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    fireEvent.click(r.getByTestId("tasks-crumb-workspace"))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace")]))

    const again = await reloadPage("w_nav")
    expect(crumbs(again.r)).toEqual([en("tasks.workspace")])
    expect(shownView(again.r)).toBe("forYou")
  })

  it("[TASKW-AC-18] a request that reaches a hibernated tab is applied when it wakes, and only once", async () => {
    const { openTasks } = await import("./openTasks")
    const { r, sleep, wake } = await dock("w_nav", { workspaceId: "ws1" })
    sleep()
    act(() => openTasks("ws1", { scopeId: "proj_1" }))
    wake()
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    expect(h.tiling.windows.w_nav.props.nav).toBeUndefined()
    // Leaving for the workspace and hibernating again does not replay it.
    fireEvent.click(r.getByTestId("tasks-crumb-workspace"))
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace")]))
    sleep()
    wake()
    await waitFor(() => expect(crumbs(r)).toEqual([en("tasks.workspace")]))
    expect(h.tiling.windows.w_nav.props.scopeId).toBeUndefined()
  })

  it("[TASKW-AC-19] a window on a project is titled with the project's name, a rename follows, the workspace is Tasks", async () => {
    const { todoWindowDefinition } = await import("../definition")
    const { useWindowTabMetaStore } = await import("../../../store/windowTabMetaStore")
    // What the tab shows (useTabState): the live title the window publishes, else getTitle(props).
    const title = (id: string) =>
      useWindowTabMetaStore.getState().meta[id]?.title ?? todoWindowDefinition.getTitle(h.tiling.windows[id].props)
    const { r } = await dock("w_title", { workspaceId: "ws1", scopeId: "proj_1" })
    await waitFor(() => expect(title("w_title")).toBe("Website"))
    expect(todoWindowDefinition.getTitle({ scopeId: "proj_1" })).toBe("Website")

    // A rename reaches the shared tree (todo_node_changed → the tree reloads).
    h.state.trees.app1.find((n) => n.nodeId === "proj_1")!.text = "Website v2"
    await reload()
    await waitFor(() => expect(title("w_title")).toBe("Website v2"))

    fireEvent.click(r.getByTestId("tasks-crumb-s_product"))
    await waitFor(() => expect(title("w_title")).toBe("Product"))
    fireEvent.click(r.getByTestId("tasks-crumb-workspace"))
    await waitFor(() => expect(title("w_title")).toBe(i18n.t("windows.todo")))
  })

  it("[TASKW-AC-20] dragging the tab of a window on a project to the navbar anchors it with the project's name; the anchor opens that project on the same view", async () => {
    const { todoWindowDefinition } = await import("../definition")
    const { windowRegistry } = await import("../../../services/windowRegistry")
    const { openProps, pinInputFromWindow } = await import("../../../components/navbarV2/pinModel")
    if (!windowRegistry.has("todo")) windowRegistry.register(todoWindowDefinition)
    const { r } = await dock("w_pin", { workspaceId: "ws1", scopeId: "proj_1" })
    pickView(r, en("tasks.view.board"))
    await waitFor(() => expect(shownView(r)).toBe("board"))

    // The rail's drop (useRailDrop → NavbarV2 onDrop) anchors pinInputFromWindow(window).
    const input = pinInputFromWindow(h.tiling.windows.w_pin, ((k: string) => en(k)) as any)
    expect(input.label).toBe("Website")
    expect(input.window).toEqual({ type: "todo", props: { workspaceId: "ws1", scopeId: "proj_1", view: "board" } })

    // Opening the anchor (NavbarV2 openPin → openWindow(type, openProps(pin))).
    cleanup()
    const opened = await dock("w_from_pin", openProps({ window: JSON.parse(JSON.stringify(input.window)) }))
    await waitFor(() => expect(crumbs(opened.r)).toEqual([en("tasks.workspace"), "Product", "◆ Website"]))
    expect(shownView(opened.r)).toBe("board")
  })
})
