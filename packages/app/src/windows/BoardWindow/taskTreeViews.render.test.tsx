/**
 * Task tree views (docs/specs/tasks/20261126_task-tree-views.md, UTTV): the
 * kanban view of the Tasks tree, now the Board view of the Tasks window
 * (TASKW-REQ-8). The todo-list tool path (callTodo) and the client are mocked
 * by an in-memory tree per app; the shared To Do store is the real one.
 *
 *   cd packages/app && npx vitest run src/windows/BoardWindow/taskTreeViews
 */
import { act, fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { allowedTransitionsOf, STATE_TRANSITIONS } from "../TodoWindow/model/states"
import { buildIndex } from "../TodoWindow/model/tree"
import type { NodeKind, NodeState, TreeNode } from "../TodoWindow/model/types"
import { decideMove } from "../TodoWindow/scope/taskGestures"
import { KANBAN_STATES, kanbanColumns } from "./kanbanModel"

type Row = TreeNode & { context?: string }

const h = vi.hoisted(() => {
  const state = { trees: {} as Record<string, any[]>, seq: 0 }
  const calls: Array<{ appId: string; tool: string; input: Record<string, any> }> = []
  const listeners = new Map<string, Set<(...a: any[]) => void>>()
  const opened: Array<{ type: string; props: Record<string, any> }> = []
  const toasts: string[] = []
  const APPS: Record<string, string> = { ws1: "app1", ws2: "app2" }
  const client = {
    on: (ev: string, fn: (...a: any[]) => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev)!.add(fn)
    },
    off: (ev: string, fn: (...a: any[]) => void) => listeners.get(ev)?.delete(fn),
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: {
      listMembers: async () => ({ members: [] }),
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
  return { state, calls, listeners, opened, toasts, client, TodoError, transitions: {} as Record<string, string[]> }
})

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../../cloud/ChannelExtras", () => ({ useChatHeaderExtra: () => null, useConversationMeta: () => ({}), useTaskCardExtra: () => null }))
vi.mock("../../components/Toast", () => ({
  useToast: () => ({
    error: (title: string, message?: string) => h.toasts.push(message ? `${title} ${message}` : title),
    success: () => {},
    show: () => {},
  }),
}))
vi.mock("../../store/tilingStore", () => {
  const api = {
    compactShell: false,
    openWindow: (type: string, props: Record<string, any>) => {
      h.opened.push({ type, props })
      return "w"
    },
    updateWindowProps: () => {},
    pinWindow: () => {},
    closeWindow: () => {},
    replaceWindow: () => {},
  }
  const useTilingStore: any = (sel?: (s: typeof api) => unknown) => (sel ? sel(api) : api)
  useTilingStore.getState = () => api
  return { useTilingStore }
})
vi.mock("../TodoWindow/data/todoApi", () => ({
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
          node: { ...n, instructions: "", allowedTransitions: [], input: null, output: null, assignedAt: null, log: [], createdAt: 0, updatedAt: 0, context: n.kind === "project" ? (n.context ?? "") : null },
        }
      }
      case "list-projects":
        return {
          projects: tree
            .filter((n) => n.kind === "project")
            .map((n) => ({
              nodeId: n.nodeId, parentId: n.parentId, name: n.text, description: n.description, context: n.context ?? "", project: null,
              archived: !!n.archived, archivedAt: null, counts: {}, total: 0, createdAt: 0, updatedAt: 0,
            })),
        }
      case "set-state": {
        const n = find(input.nodeId)
        if (!h.transitions[n.state].includes(input.state))
          throw new h.TodoError(`Cannot move a task from "${n.state}" to "${input.state}".`, "INVALID_TRANSITION")
        if (input.state === "blocked" && !input.reason) throw new h.TodoError("A blocked task needs a reason.", "REASON_REQUIRED")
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
      case "toggle-complete": {
        // The task and every task below it become done.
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
        if (input.context !== undefined) n.context = input.context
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
    plannedFor: null, dayOrder: null, plannedTime: null, assignee: null, project: null, tags: [], childCount: 0, completedChildren: 0,
    ...extra,
  }
}
const task = (id: string, parentId: string | null, state: NodeState, extra: Partial<Row> = {}) => node(id, parentId, "task", { state, ...extra })

/** One project with a task per state, a nested task, a cancelled one and archived ones. */
function projectTree(): Row[] {
  return [
    node("proj_1", null, "project", { text: "Website", description: "The new site", context: "Use British English." }),
    task("t_plan", "proj_1", "planning", { text: "Plan the launch" }),
    task("t_pend", "proj_1", "pending", { text: "Write the copy", tags: ["design"] }),
    node("g_design", "proj_1", "group", { text: "Design" }),
    task("t_nested", "g_design", "pending", { text: "Draw the hero", assignee: { kind: "agent", id: "agent_1" } }),
    task("t_work", "proj_1", "working", { text: "Build the page", assignee: { kind: "agent", id: "agent_1" } }),
    task("t_rev", "proj_1", "review", { text: "Check the links" }),
    task("t_done", "proj_1", "done", { text: "Buy the domain" }),
    task("t_cancel", "proj_1", "cancelled", { text: "Cancelled idea" }),
    task("t_arch", "proj_1", "pending", { text: "Archived chore", archived: true }),
    node("g_arch", "proj_1", "group", { text: "Old stuff", archived: true }),
    task("t_under_arch", "g_arch", "pending", { text: "Under an archived group" }),
    task("t_outside", null, "pending", { text: "Outside the project" }),
  ]
}

const en = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { lng: "en-US", ...opts }) as string

function drop(column: HTMLElement, nodeId: string) {
  const e = new Event("drop", { bubbles: true, cancelable: true })
  Object.assign(e, { dataTransfer: { getData: () => nodeId } })
  act(() => {
    column.dispatchEvent(e)
  })
}
const setStates = () => h.calls.filter((c) => c.tool === "set-state").map((c) => c.input)
const cardsIn = (root: HTMLElement, state: string) =>
  Array.from(root.querySelectorAll(`[data-testid="board-column-${state}"] [data-testid^="task-card-"]`))
    .map((el) => el.getAttribute("data-testid")!)
    .filter((id) => !id.startsWith("task-card-path-") && !id.startsWith("task-card-dep-lock-") && !id.startsWith("task-card-agent-hours-"))
    .map((id) => id.replace("task-card-", ""))

/** The kanban view lives in the Tasks window now: a project's Board view (TASKW-REQ-8). */
let winSeq = 0
async function renderBoard(projectId: string, workspaceId = "ws1") {
  const { TodoWindowContent } = await import("../TodoWindow/TodoWindowContent")
  return renderWithTamagui(<TodoWindowContent windowId={`w_board${++winSeq}`} workspaceId={workspaceId} scopeId={projectId} view="board" />)
}
/** What the window says went wrong (its error toast). */
const errorShown = (r: { queryByRole: (role: string) => HTMLElement | null }) => r.queryByRole("alert")?.textContent ?? null

beforeEach(async () => {
  Object.assign(h.transitions, STATE_TRANSITIONS)
  h.calls.length = 0
  h.opened.length = 0
  h.toasts.length = 0
  pos = 0
  h.state.trees = { app1: projectTree(), app2: [node("proj_other", null, "project", { text: "Other workspace project" })] }
  // The store is module state shared by the tests: start each from the mocked backend.
  const { loadTree, loadProjects } = await import("../TodoWindow/data/todoStore")
  await act(async () => {
    await Promise.all([loadTree("app1"), loadTree("app2"), loadProjects("app1"), loadProjects("app2")])
  })
  h.calls.length = 0
})

describe("the kanban view of the tree (model)", () => {
  it("[UTTV-AC-1] six columns in order, tasks of every depth with their path in tree order, no cancelled or archived task", () => {
    const cols = kanbanColumns(buildIndex(projectTree()), "proj_1")
    expect(cols.map((c) => c.state)).toEqual(["planning", "pending", "working", "blocked", "review", "done"])
    expect(cols.find((c) => c.state === "pending")!.cards.map((c) => [c.node.nodeId, c.path])).toEqual([
      ["t_pend", []],
      ["t_nested", ["Design"]],
    ])
    const all = cols.flatMap((c) => c.cards.map((x) => x.node.nodeId))
    for (const hidden of ["t_cancel", "t_arch", "t_under_arch", "t_outside"]) expect(all).not.toContain(hidden)
    // A group and the whole workspace tree are scopes too.
    expect(kanbanColumns(buildIndex(projectTree()), "g_design").flatMap((c) => c.cards.map((x) => x.node.nodeId))).toEqual(["t_nested"])
    const whole = kanbanColumns(buildIndex(projectTree()), null)
    expect(whole.find((c) => c.state === "pending")!.cards.map((c) => [c.node.nodeId, c.path])).toEqual([
      ["t_pend", ["Website"]],
      ["t_nested", ["Website", "Design"]],
      ["t_outside", []],
    ])
  })

  it("[UTTV-AC-2] a drop follows the tree's transitions: same column nothing, allowed sets, not allowed is refused, block and send-back ask first", () => {
    const index = buildIndex(projectTree())
    // A blocked task here was blocked while working (APO-REQ-8: it unblocks to working only).
    const at = (state: NodeState) => ({ nodeId: "t_pend", state, blockedFrom: state === "blocked" ? ("working" as const) : null, assignee: null })
    expect(decideMove(index, at("pending"), "pending")).toEqual({ kind: "none" })
    expect(decideMove(index, at("pending"), "working")).toEqual({ kind: "set", to: "working" })
    expect(decideMove(index, at("planning"), "review")).toEqual({ kind: "refused", from: "planning", to: "review", allowed: STATE_TRANSITIONS.planning })
    expect(decideMove(index, at("working"), "blocked")).toEqual({ kind: "askReason" })
    expect(decideMove(index, at("review"), "working")).toEqual({ kind: "askNote" })
    for (const from of [...KANBAN_STATES, "cancelled" as const])
      for (const to of KANBAN_STATES) {
        const d = decideMove(index, at(from), to)
        if (from !== to) expect(d.kind === "refused").toBe(!allowedTransitionsOf(at(from)).includes(to))
      }
  })

  it("[UTTV-AC-1] 500 open tasks are sorted into columns well within a second (UTTV-NFR-1)", () => {
    pos = 0
    const nodes: Row[] = [node("p", null, "project")]
    for (let i = 0; i < 50; i++) {
      nodes.push(node(`g${i}`, "p", "group"))
      for (let j = 0; j < 10; j++) nodes.push(task(`t${i}_${j}`, `g${i}`, KANBAN_STATES[(i + j) % 5]))
    }
    const t0 = performance.now()
    const cols = kanbanColumns(buildIndex(nodes), "p")
    const ms = performance.now() - t0
    expect(cols.reduce((n, c) => n + c.cards.length, 0)).toBe(500)
    expect(ms).toBeLessThan(1000)
  })
})

describe("the kanban view in the Tasks window", () => {
  it("[UTTV-AC-1] shows the project's six columns in order, the nested task with its path, and no cancelled or archived task", async () => {
    const r = await renderBoard("proj_1")
    await waitFor(() => expect(r.getByTestId("kanban-view")).toBeTruthy())
    const columns = Array.from(r.container.querySelectorAll('[data-testid^="board-column-"]'))
      .map((el) => el.getAttribute("data-testid")!)
      .filter((id) => !id.startsWith("board-column-count-"))
    expect(columns).toEqual(KANBAN_STATES.map((s) => `board-column-${s}`))
    expect(cardsIn(r.container, "pending")).toEqual(["t_pend", "t_nested"])
    expect(r.getByTestId("task-card-path-t_nested").textContent).toBe("Design")
    expect(r.queryByTestId("task-card-path-t_pend")).toBeNull()
    for (const hidden of ["Cancelled idea", "Archived chore", "Under an archived group", "Outside the project"]) expect(r.queryByText(hidden)).toBeNull()
  })

  it("[UTTV-AC-2] pending → working sets the state; planning → review stays with the reason; working → blocked asks for the reason first; own column does nothing", async () => {
    const r = await renderBoard("proj_1")
    await waitFor(() => expect(r.getByTestId("kanban-view")).toBeTruthy())

    // Its own column: nothing.
    drop(r.getByTestId("board-column-pending"), "t_pend")
    expect(setStates()).toEqual([])

    // pending → working: the tree's set-state, and the card moves.
    drop(r.getByTestId("board-column-working"), "t_pend")
    await waitFor(() => expect(setStates()).toEqual([{ nodeId: "t_pend", state: "working" }]))
    await waitFor(() => expect(cardsIn(r.container, "working")).toEqual(["t_pend", "t_work"]))

    // planning → review: refused, said why, card in place, nothing asked of the backend.
    h.calls.length = 0
    drop(r.getByTestId("board-column-review"), "t_plan")
    expect(setStates()).toEqual([])
    expect(errorShown(r)).toContain(en("todo.error", { message: en("board.moveRefused", { from: "Planning", to: "In review", allowed: "Pending, Cancelled" }) }))
    expect(cardsIn(r.container, "planning")).toEqual(["t_plan"])

    // working → blocked: the reason first (primary disabled while empty), then set-state with it.
    drop(r.getByTestId("board-column-blocked"), "t_work")
    expect(setStates()).toEqual([])
    expect(r.getByTestId("task-question")).toBeTruthy()
    const field = r.getByPlaceholderText(en("todo.stateMenu.blockPlaceholder"))
    const submit = () => Array.from(r.getByTestId("task-question").querySelectorAll("[role=button]")).find((b) => b.textContent === en("todo.stateMenu.block"))!
    expect(submit().getAttribute("aria-disabled")).toBe("true")
    fireEvent.change(field, { target: { value: "Waiting for the logo" } })
    fireEvent.click(submit())
    await waitFor(() => expect(setStates()).toEqual([{ nodeId: "t_work", state: "blocked", reason: "Waiting for the logo" }]))
    await waitFor(() => expect(cardsIn(r.container, "blocked")).toEqual(["t_work"]))
    expect(r.queryByTestId("task-question")).toBeNull()

    // review → working: the send-back note first, sent as the reply.
    h.calls.length = 0
    drop(r.getByTestId("board-column-working"), "t_rev")
    expect(setStates()).toEqual([])
    fireEvent.change(r.getByPlaceholderText(en("todo.sendBack.placeholder")), { target: { value: "Two links are dead" } })
    fireEvent.click(r.getByText(en("todo.sendBack.submit")).closest("[role=button]")!)
    await waitFor(() => expect(setStates()).toEqual([{ nodeId: "t_rev", state: "working", reply: "Two links are dead" }]))
  })

  it("[UTTV-AC-2] a change the backend refuses leaves the card where it was and says why", async () => {
    const r = await renderBoard("proj_1")
    await waitFor(() => expect(r.getByTestId("kanban-view")).toBeTruthy())
    // The backend's table is stricter than the client's for this drop.
    h.transitions.pending = []
    drop(r.getByTestId("board-column-working"), "t_pend")
    await waitFor(() => expect(errorShown(r)).toContain(en("todo.error", { message: 'Cannot move a task from "pending" to "working".' })))
    expect(cardsIn(r.container, "pending")).toEqual(["t_pend", "t_nested"])
  })

  it("[UTTV-AC-8] dropping on Done a task with a working child asks first: only this one completes the parent alone, complete all completes both, cancel changes nothing", async () => {
    h.state.trees.app1.push(task("t_child", "t_pend", "working", { text: "Child at work" }))
    const { loadTree } = await import("../TodoWindow/data/todoStore")
    await act(async () => loadTree("app1"))
    const r = await renderBoard("proj_1")
    await waitFor(() => expect(r.getByTestId("kanban-view")).toBeTruthy())
    const writes = () => h.calls.filter((c) => c.tool === "set-state" || c.tool === "toggle-complete")
    const state = (id: string) => h.state.trees.app1.find((n) => n.nodeId === id).state
    const press = (label: string) => fireEvent.click(r.getByText(en(label)).closest("[role=button]")!)

    // Cancel: the question goes, nothing changes, the card stays.
    drop(r.getByTestId("board-column-done"), "t_pend")
    expect(r.getByTestId("task-question").textContent).toContain(en("todo.complete.openChildren", { count: 1, list: "Child at work" }))
    expect(writes()).toEqual([])
    press("todo.complete.cancel")
    expect(r.queryByTestId("task-question")).toBeNull()
    expect(writes()).toEqual([])
    expect(cardsIn(r.container, "pending")).toContain("t_pend")

    // Only this one: the tree's set-state on the parent alone.
    drop(r.getByTestId("board-column-done"), "t_pend")
    press("todo.complete.onlyThis")
    await waitFor(() => expect(writes().map((c) => [c.tool, c.input])).toEqual([["set-state", { nodeId: "t_pend", state: "done" }]]))
    await waitFor(() => expect(cardsIn(r.container, "done")).toContain("t_pend"))
    expect(state("t_child")).toBe("working")

    // Complete all: the tree's toggle-complete, parent and child done.
    h.state.trees.app1.find((n) => n.nodeId === "t_pend").state = "pending"
    await act(async () => loadTree("app1"))
    h.calls.length = 0
    drop(r.getByTestId("board-column-done"), "t_pend")
    press("todo.complete.all")
    await waitFor(() => expect(writes().map((c) => [c.tool, c.input])).toEqual([["toggle-complete", { nodeId: "t_pend" }]]))
    expect(state("t_pend")).toBe("done")
    expect(state("t_child")).toBe("done")
    await waitFor(() => expect(cardsIn(r.container, "done")).toEqual(expect.arrayContaining(["t_pend", "t_child"])))

    // A task with nothing open below goes straight to Done.
    h.calls.length = 0
    drop(r.getByTestId("board-column-done"), "t_rev")
    await waitFor(() => expect(writes().map((c) => c.input)).toEqual([{ nodeId: "t_rev", state: "done" }]))
  })

  it("[UTTV-AC-1] a card opens the tree's task detail (the Tasks window's task panel), not a detail of its own", async () => {
    const r = await renderBoard("proj_1")
    fireEvent.click(await waitFor(() => r.getByTestId("task-card-t_nested")))
    const panel = await waitFor(() => r.getByTestId("task-panel"))
    await waitFor(() => expect(panel.querySelector('[data-testid="todo-action-bar"]')).toBeTruthy())
    expect(h.opened).toEqual([])
  })
})

describe("creating a project", () => {
  it("[UTTV-AC-5] creating a project (the navbar's way in) creates a project node at the root of the tree", async () => {
    // The navbar's "New project" calls createProject on the workspace's app.
    const { createProject } = await import("../TodoWindow/data/todoStore")
    const created = await createProject("app1", "Podcast", "A weekly show")
    expect(h.calls.find((c) => c.tool === "add-node")!.input).toEqual({ kind: "project", text: "Podcast", description: "A weekly show" })
    expect(h.state.trees.app1.find((n) => n.nodeId === created.nodeId)).toMatchObject({ kind: "project", parentId: null, text: "Podcast" })
  })
})
