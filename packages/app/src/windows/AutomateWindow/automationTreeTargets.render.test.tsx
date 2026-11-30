/**
 * The Automate screen offers the projects of the Tasks tree and a state where
 * it offered a board and a column (docs/specs/tasks/20261126_task-tree-external.md,
 * UTTX-REQ-4). The client and the todo-list tool path are mocked; the backend's
 * acceptance of a state is covered by automate-domain-handlers.test.ts.
 *
 *   cd packages/app && npx vitest run src/windows/AutomateWindow/automationTreeTargets
 */
import "../../i18n"
import { fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"
import type { AutomateStarter } from "./types/automate"

const h = vi.hoisted(() => {
  const saved: Array<{ workspaceId: string; input: any }> = []
  const calls: Array<{ tool: string; input: any }> = []
  const client = {
    on: () => {},
    off: () => {},
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: { listWorkspaceApps: async () => ({ apps: [{ appId: "app1", mcaId: "mca.teros.todo-list" }] }) },
    agent: { listAgents: async () => ({ agents: [{ agentId: "agent_1", name: "Iria" }] }) },
    channel: { list: async () => ({ channels: [] }) },
    automate: {
      listFlows: async () => ({ flows: [] }),
      listEventTopics: async () => ({ topics: [] }),
      listWebhookCalls: async () => ({ calls: [] }),
      listExecutions: async () => ({ executions: [] }),
      updateStarter: async (workspaceId: string, _id: string, input: any) => {
        saved.push({ workspaceId, input })
        return {}
      },
      createStarter: async (workspaceId: string, input: any) => {
        saved.push({ workspaceId, input })
        return {}
      },
    },
  }
  return { saved, calls, client }
})

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../TodoWindow/data/todoApi", () => ({
  TodoError: class extends Error {},
  callTodo: async (_appId: string, tool: string, input: any) => {
    h.calls.push({ tool, input })
    if (tool === "list-projects") {
      const p = (nodeId: string, name: string, archived: boolean) => ({
        nodeId, parentId: null, name, description: "", context: "", project: null, archived, archivedAt: null,
        counts: {}, total: 0, createdAt: 0, updatedAt: 0,
      })
      return { projects: [p("proj_web", "Website", false), p("proj_old", "Retired", true)] }
    }
    return {}
  },
}))

const en = (key: string) => i18n.t(key, { lng: "en-US" }) as string

const starter: AutomateStarter = {
  starterId: "st_1",
  name: "Issues to tasks",
  type: "webhook",
  enabled: true,
  workspaceId: "ws1",
  createdBy: "user_1",
  createdAt: "2026-11-26T09:00:00.000Z",
  trigger: { type: "webhook", callCount: 0 },
  action: { type: "create-task", projectId: "proj_web", agentId: "agent_1", targetColumnId: "pending", titleTemplate: "Issue {{payload.title}}", instructionsTemplate: "Triage it" },
} as AutomateStarter

beforeEach(() => {
  h.saved.length = 0
  h.calls.length = 0
})

describe("Automate on the task tree", () => {
  it("[UTTX-AC-4] a create-task automation offers the tree's projects and the states planning and pending, and saves the project node and the state", async () => {
    const { AutomationDetailScreen } = await import("./AutomationDetailScreen")
    const r = renderWithTamagui(
      <AutomationDetailScreen starter={starter} workspaceId="ws1" onBack={() => {}} onSaved={() => {}} />,
    )
    // The tree's projects: active ones only (the backend refuses an archived one).
    fireEvent.click(await waitFor(() => r.getByTestId("automation-project-select")))
    await waitFor(() => expect(r.getByTestId("automation-project-select-opt-proj_web")).toBeTruthy())
    expect(r.queryByTestId("automation-project-select-opt-proj_old")).toBeNull()
    fireEvent.click(r.getByTestId("automation-project-select-opt-proj_web"))
    expect(h.calls.some((c) => c.tool === "list-projects")).toBe(true)

    // The states, not columns.
    fireEvent.click(r.getByTestId("automation-column-select"))
    expect(r.getByTestId("automation-column-select-opt-planning").textContent).toBe(en("todo.state.planning"))
    expect(r.getByTestId("automation-column-select-opt-pending").textContent).toBe(en("todo.state.pending"))
    expect(r.queryByTestId("automation-column-select-opt-working")).toBeNull()
    fireEvent.click(r.getByTestId("automation-column-select-opt-planning"))

    fireEvent.click(r.getByTestId("automation-save"))
    await waitFor(() => expect(h.saved).toHaveLength(1))
    expect(h.saved[0].input.action).toMatchObject({ type: "create-task", projectId: "proj_web", targetColumnId: "planning" })
  })

  it("[UTTX-AC-4] a new automation that creates a task lands in pending unless another state is chosen", async () => {
    const { AutomationDetailScreen } = await import("./AutomationDetailScreen")
    const r = renderWithTamagui(<AutomationDetailScreen workspaceId="ws1" onBack={() => {}} onSaved={() => {}} />)
    await waitFor(() => expect(r.getByTestId("automation-save")).toBeTruthy())
    // Switch the action to create-task and look at the state picker's value.
    for (const el of r.getAllByText(i18n.t("automate.action.createTask", { lng: "en-US", defaultValue: "Create task" }) as string)) fireEvent.click(el)
    await waitFor(() => expect(r.getByTestId("automation-column-select").textContent).toContain(en("todo.state.pending")))
  })
})
