/**
 * The Mission view of a project (docs/specs/tasks/20261126_task-tree-views.md,
 * UTTV-REQ-10, UTTV-REQ-7). The todo-list tool path (callTodo) and the client
 * are mocked by an in-memory tree and activity per app; the shared To Do store
 * is the real one.
 *
 *   cd packages/app && npx vitest run src/windows/BoardWindow/missionView
 */
import { act, fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import { buildIndex } from "../TodoWindow/model/tree"
import type { NodeKind, NodeState, TreeNode } from "../TodoWindow/model/types"
import { burnupPoints, missionStatus, projectAssignees } from "./missionModel"

const h = vi.hoisted(() => {
  const state = { trees: {} as Record<string, any[]>, activity: {} as Record<string, Record<string, any>>, seq: 0 }
  const calls: Array<{ appId: string; tool: string; input: Record<string, any> }> = []
  const listeners = new Map<string, Set<(...a: any[]) => void>>()
  const APPS: Record<string, string> = { ws1: "app1", ws2: "app2" }
  const client = {
    on: (ev: string, fn: (...a: any[]) => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set())
      listeners.get(ev)!.add(fn)
    },
    off: (ev: string, fn: (...a: any[]) => void) => listeners.get(ev)?.delete(fn),
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: {
      listMembers: async () => ({
        members: [
          { type: "agent", id: "agent_1", name: "Iria" },
          { type: "user", id: "user_1", name: "Pablo" },
        ],
      }),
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
  return { state, calls, listeners, client, TodoError }
})

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../TodoWindow/data/todoApi", () => ({
  TodoError: h.TodoError,
  callTodo: async (appId: string, tool: string, input: Record<string, any> = {}) => {
    h.calls.push({ appId, tool, input })
    const tree = (h.state.trees[appId] ??= [])
    switch (tool) {
      case "get-tree":
        return { tree: tree.map((n) => ({ ...n })) }
      case "get-node": {
        const n = tree.find((x) => x.nodeId === input.nodeId)
        if (!n) throw new h.TodoError("Node not found", "NOT_FOUND")
        return {
          node: { ...n, instructions: "", allowedTransitions: [], input: null, output: null, assignedAt: null, log: [], createdAt: 0, updatedAt: 0, context: n.kind === "project" ? "" : null },
        }
      }
      case "list-projects":
        return { projects: [] }
      case "get-project-activity": {
        // The backend reads only the caller's workspace: another app's project is not found.
        const project = tree.find((n) => n.nodeId === input.projectId)
        if (!project) throw new h.TodoError(`Node "${input.projectId}" not found.`, "NOT_FOUND")
        return { project: { nodeId: project.nodeId, name: project.text }, ...h.state.activity[appId][input.projectId] }
      }
      default:
        return {}
    }
  },
}))

let pos = 0
function node(nodeId: string, parentId: string | null, kind: NodeKind, extra: Partial<TreeNode> = {}): TreeNode {
  return {
    nodeId, parentId, text: nodeId, description: "", kind, state: kind === "task" ? "pending" : null, blockedReason: null, blockedFrom: null,
    completed: false, collapsed: false, position: pos++, progress: null, reportedProgress: null, hasInput: false, hasOutput: false,
    plannedFor: null, dayOrder: null, plannedTime: null, assignee: null, project: null, tags: [], childCount: 0, completedChildren: 0,
    ...extra,
  }
}
const task = (id: string, parentId: string | null, state: NodeState, extra: Partial<TreeNode> = {}) => node(id, parentId, "task", { state, ...extra })
const agent1 = { kind: "agent" as const, id: "agent_1" }
const pablo = { kind: "user" as const, id: "user_1" }

function projectTree(): TreeNode[] {
  return [
    node("proj_1", null, "project", { text: "Website", description: "The new site" }),
    task("t_plan", "proj_1", "planning", { text: "Plan the launch", assignee: pablo }),
    task("t_pend", "proj_1", "pending", { text: "Write the copy" }),
    node("g_design", "proj_1", "group", { text: "Design" }),
    task("t_nested", "g_design", "pending", { text: "Draw the hero", assignee: agent1 }),
    task("t_work", "proj_1", "working", { text: "Build the page", assignee: agent1, running: true, channelId: "ch_work" }),
    task("t_block", "proj_1", "blocked", { text: "Buy the fonts", blockedReason: "Waiting for the budget", blockedFrom: "working", assignee: pablo }),
    task("t_rev", "proj_1", "review", { text: "Check the links" }),
    task("t_done", "proj_1", "done", { text: "Buy the domain", assignee: agent1 }),
    task("t_cancel", "proj_1", "cancelled", { text: "Cancelled idea", assignee: { kind: "agent", id: "agent_gone" } }),
    task("t_arch", "proj_1", "pending", { text: "Archived chore", archived: true }),
    task("t_outside", null, "working", { text: "Outside the project", running: true }),
  ]
}

const DAYS = ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26"]
const day = (date: string, extra: Record<string, number> = {}) => ({
  date, tasksCreated: 0, tasksMoved: 0, tasksCompleted: 0, tasksBlocked: 0, tasksArchived: 0, tasksStarted: 0,
  progressNotesPosted: 0, dependenciesAdded: 0, dependenciesRemoved: 0, assignmentsMade: 0, unassignmentsMade: 0, ...extra,
})
const event = (eventId: string, eventType: string, taskId: string, taskTitle: string, minutesAgo: number, details?: Record<string, unknown>, actor = "agent_1") => ({
  eventId, projectId: "proj_1", taskId, taskTitle, eventType, actor, timestamp: new Date(Date.now() - minutesAgo * 60000).toISOString(),
  ...(details ? { details } : {}),
})

const en = (key: string, opts?: Record<string, unknown>) => i18n.t(key, { lng: "en-US", ...opts }) as string

async function renderMission(projectId: string, extra: Record<string, unknown> = {}) {
  const { MissionView } = await import("./MissionView")
  return renderWithTamagui(<MissionView projectId={projectId} workspaceId="ws1" {...extra} />)
}

beforeEach(async () => {
  h.calls.length = 0
  pos = 0
  h.state.trees = { app1: projectTree(), app2: [node("proj_other", null, "project", { text: "Other workspace project" })] }
  h.state.activity = {
    app1: {
      proj_1: {
        events: [
          event("e3", "task.blocked", "t_block", "Buy the fonts", 5, { fromStatus: "working", toStatus: "blocked", note: "Waiting for the budget" }, "user_1"),
          event("e2", "task.started", "t_work", "Build the page", 30, { fromStatus: "pending", toStatus: "working" }),
          event("e1", "task.created", "t_pend", "Write the copy", 60, undefined, "system"),
          event("e0", "task.priority_changed", "t_pend", "Write the copy", 61),
        ],
        daily: DAYS.map((d, i) => day(d, i === 6 ? { tasksCreated: 2, tasksCompleted: 1, tasksBlocked: 1 } : {})),
      },
    },
    app2: { proj_other: { events: [], daily: DAYS.map((d) => day(d)) } },
  }
  const { loadTree } = await import("../TodoWindow/data/todoStore")
  await act(async () => {
    await Promise.all([loadTree("app1"), loadTree("app2")])
  })
  h.calls.length = 0
})

describe("the Mission view (model)", () => {
  it("[UTTV-AC-14] counts per state and share done, running and blocked, of the project and everything below it", () => {
    const s = missionStatus(buildIndex(projectTree()), "proj_1")
    expect(s.counts).toEqual({ planning: 1, pending: 2, working: 1, blocked: 1, review: 1, done: 1 })
    expect(s.total).toBe(7)
    expect(s.shareDone).toBeCloseTo(1 / 7)
    expect(s.running.map((n) => n.nodeId)).toEqual(["t_work"])
    expect(s.blocked.map((n) => n.nodeId)).toEqual(["t_block"])
    expect(s.tasks.map((n) => n.nodeId)).toEqual(["t_plan", "t_pend", "t_nested", "t_work", "t_block", "t_rev", "t_done"])
  })

  it("[UTTV-AC-14] the agents and people of a project are the assignees of its tasks, each with the open ones (UTTV-REQ-7)", () => {
    const s = missionStatus(buildIndex(projectTree()), "proj_1")
    expect(projectAssignees(s.tasks).map((a) => [a.assignee, a.open])).toEqual([
      [pablo, 2],
      [agent1, 2],
    ])
  })

  it("[UTTV-AC-14] the daily progress chart lays the daily statistics over today's numbers", () => {
    const daily = DAYS.map((d, i) => day(d, i === 5 ? { tasksCreated: 3, tasksCompleted: 1 } : i === 6 ? { tasksCreated: 1, tasksCompleted: 2, tasksBlocked: 1 } : {}))
    const points = burnupPoints(daily, 10, 4)
    expect(points.map((p) => [p.date, p.totalAtDate, p.cumulativeDone, p.blockedByDep])).toEqual([
      ["2026-11-20", 6, 1, 0],
      ["2026-11-21", 6, 1, 0],
      ["2026-11-22", 6, 1, 0],
      ["2026-11-23", 6, 1, 0],
      ["2026-11-24", 6, 1, 0],
      ["2026-11-25", 9, 2, 0],
      ["2026-11-26", 10, 4, 1],
    ])
    expect(burnupPoints(DAYS.map((d) => day(d)), 0, 0)).toEqual([])
  })
})

describe("the Mission view", () => {
  it("[UTTV-AC-14] shows the counts per state, the running and blocked tasks, the newest events and the agents and people with their open tasks", async () => {
    const r = await renderMission("proj_1")
    await waitFor(() => expect(r.getByTestId("mission-view")).toBeTruthy())
    expect(r.getByTestId("mission-title").textContent).toBe("Website")
    expect(r.getByTestId("mission-meta").textContent).toContain(en("board.mission.metaDone", { percent: 14 }))
    for (const [state, n] of Object.entries({ planning: 1, pending: 2, working: 1, blocked: 1, review: 1, done: 1 }))
      expect(r.getByTestId(`mission-count-${state}`).textContent).toBe(`${en(`todo.state.${state}`)}${n}`)

    // Running and blocked: the project's, not the task outside it.
    expect(r.getByTestId("mission-running-t_work")).toBeTruthy()
    expect(r.queryByTestId("mission-running-t_outside")).toBeNull()
    expect(r.getByTestId("mission-blocked-t_block").textContent).toContain("Waiting for the budget")

    // Activity: newest first; priority (gone from the tree) is not shown.
    const ids = Array.from(r.getByTestId("mission-activity").querySelectorAll('[data-testid^="mission-event-"]')).map((el) =>
      el.getAttribute("data-testid"),
    )
    expect(ids).toEqual(["mission-event-e3", "mission-event-e2", "mission-event-e1"])
    expect(r.getByTestId("mission-event-e3").textContent).toContain("Pablo")
    expect(r.getByTestId("mission-event-e3").textContent).toContain(en("board.mission.verb.blocked"))
    expect(r.getByTestId("mission-event-e2").textContent).toContain(en("todo.state.working"))
    expect(r.getByTestId("mission-event-e1").textContent).toContain(en("board.mission.system"))
    expect(h.calls.filter((c) => c.tool === "get-project-activity").map((c) => c.input)).toEqual([{ projectId: "proj_1" }])

    // Team: assignees below the project with their open tasks (UTTV-REQ-7); the cancelled task's assignee is not one.
    expect(r.getByTestId("mission-member-open-user_1").textContent).toBe(en("project.agentOpenTasks", { count: 2 }))
    expect(r.getByTestId("mission-member-open-agent_1").textContent).toBe(en("project.agentOpenTasks", { count: 2 }))
    expect(r.getByTestId("mission-member-agent_1").textContent).toContain("Iria")
    expect(r.queryByTestId("mission-member-agent_gone")).toBeNull()

    // No slots, play switch or priority.
    const text = r.getByTestId("mission-view").textContent!.toLowerCase()
    for (const gone of ["slot", "priority"]) expect(text).not.toContain(gone)

    // The daily progress chart is drawn.
    expect(r.container.querySelector('[data-testid="mission-burn-chart"]')).toBeTruthy()
  })

  it("[UTTV-AC-14] the host decides what opening a task or a conversation does", async () => {
    const onOpenTask = vi.fn()
    const onOpenConversation = vi.fn()
    const r = await renderMission("proj_1", { onOpenTask, onOpenConversation })
    fireEvent.click(await waitFor(() => r.getByTestId("mission-running-t_work")))
    expect(onOpenTask).toHaveBeenCalledWith("t_work")
  })

  it("[UTTV-AC-15] completing a task of the project adds its event to the activity without reloading", async () => {
    const r = await renderMission("proj_1")
    await waitFor(() => expect(r.getByTestId("mission-event-e3")).toBeTruthy())
    // The task is completed elsewhere: the backend records its event and notifies.
    h.state.trees.app1.find((n) => n.nodeId === "t_rev").state = "done"
    h.state.activity.app1.proj_1.events.unshift(event("e4", "task.completed", "t_rev", "Check the links", 0, { fromStatus: "review", toStatus: "done" }))
    act(() => h.listeners.get("todo_node_changed")?.forEach((fn) => fn({})))
    await waitFor(() => expect(r.getByTestId("mission-event-e4").textContent).toContain(en("board.mission.verb.completed")))
    await waitFor(() => expect(r.getByTestId("mission-count-done").textContent).toBe(`${en("todo.state.done")}2`))
  })

  it("[UTTV-AC-15] the activity of another workspace's project is refused", async () => {
    const r = await renderMission("proj_other")
    await waitFor(() => expect(r.getByText(en("todo.empty.missingTitle"))).toBeTruthy())
    expect(h.calls.filter((c) => c.tool === "get-project-activity")).toEqual([{ appId: "app1", tool: "get-project-activity", input: { projectId: "proj_other" } }])
    expect(r.queryByText("Other workspace project")).toBeNull()
  })
})
