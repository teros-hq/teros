/**
 * A workflow task's output is filled in the task's detail
 * (docs/specs/tasks/20261126_task-tree-external.md, UTTX-REQ-5): the task a
 * workflow creates carries its output gate's form as its expected output
 * (expectedOutputOfArtifact, backend), the detail's Output tab fills it through
 * set-output, and handing it in (review or done) runs the gate in the backend
 * (advanceWorkflowOfTask): a rejected output sends the task back to working
 * with the reason in its log. The gate itself is covered by
 * packages/backend/tests/unit/task-tree-workflow.test.ts; here the todo-list
 * tool path is mocked and answers as the backend does.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/node/workflowOutput
 */
import { fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import type { NodeDetail } from "../model/types"

const REJECTION = "⚠️ Workflow output rejected: total: Required. Fix the output and complete the task again."

const h = vi.hoisted(() => {
  const state = { nodes: {} as Record<string, Record<string, any>> }
  const calls: Array<{ tool: string; input: Record<string, any> }> = []
  const client = {
    on: () => {},
    off: () => {},
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: { listMembers: async () => ({ members: [] }) },
  }
  const callTodo = async (_appId: string, tool: string, input: Record<string, any>) => {
    calls.push({ tool, input })
    const n = state.nodes[input.nodeId as string]
    if (tool === "get-node") return { node: n }
    if (tool === "get-tree") return { tree: [] }
    if (tool === "set-output" && n) {
      n.output = input.output
      n.hasOutput = !!input.output
    }
    if (tool === "set-state" && n) {
      // The output gate: a total is required. A rejected output sends the task back to working, with the reason in its log.
      const values = n.output?.values ?? {}
      if ((input.state === "done" || input.state === "review") && (values.total === undefined || values.total === "")) {
        n.state = "working"
        n.log = [...n.log, { timestamp: Date.now(), text: (globalThis as any).__REJECTION__, actor: { kind: "system" } }]
      } else n.state = input.state
    }
    return {}
  }
  return { client, state, calls, callTodo }
})

vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../data/todoApi", () => ({
  callTodo: (...a: [string, string, Record<string, unknown>]) => h.callTodo(...a),
  TodoError: class extends Error {},
}))

const en = (key: string) => i18n.t(key, { lng: "en-US" }) as string

/** A task created by a workflow whose output gate is an artifact with a required total and a note. */
function workflowTask(): NodeDetail {
  return {
    nodeId: "wf1", parentId: null, text: "Approve the invoice", description: "", instructions: "", kind: "task", project: null, context: null, tags: [],
    state: "working", blockedReason: null, blockedFrom: null, allowedTransitions: ["review", "blocked", "pending", "done", "cancelled"], progress: null, reportedProgress: null,
    input: null, output: null, hasInput: false, hasOutput: false, plannedFor: null, dayOrder: null, plannedTime: null,
    assignee: { kind: "user", id: "u1" }, assignedAt: null, completed: false, collapsed: false, position: 0, log: [], createdAt: 0, updatedAt: 0,
    expectedOutput: {
      format: "form",
      fields: [
        { id: "total", label: "Total", type: "number", required: true },
        { id: "note", label: "Note", type: "text" },
      ] as any,
    },
  }
}

beforeEach(() => {
  h.calls.length = 0
  ;(globalThis as any).__REJECTION__ = REJECTION
  h.state.nodes = { wf1: workflowTask() as unknown as Record<string, any> }
})

describe("a workflow task's output in its detail", () => {
  it("[UTTX-AC-5] the detail shows the gate's form, fills it through set-output, and an output the gate refuses keeps the task open with the reason", async () => {
    const { TodoNodeWindowContent } = await import("./TodoNodeWindowContent")
    const r = renderWithTamagui(<TodoNodeWindowContent workspaceId="ws1" appId="app1" nodeId="wf1" />)
    fireEvent.click(await waitFor(() => r.getByRole("tab", { name: /Output/ })))

    // The gate's form: Fill in writes its fields, empty, through set-output.
    fireEvent.click(await waitFor(() => r.getByText(en("todo.expected.fillIn"))))
    await waitFor(() =>
      expect(h.calls.filter((c) => c.tool === "set-output").map((c) => c.input.output)).toEqual([
        { format: "form", fields: workflowTask().expectedOutput!.fields, values: {} },
      ]),
    )
    await waitFor(() => expect(r.getByText("Total")).toBeTruthy())
    expect(r.getByText("Note")).toBeTruthy()

    // Handing it in without the required total: the gate refuses, the task stays open and says why.
    fireEvent.click(r.getByText(en("todo.verb.working_review")).closest("[role=button]")!)
    await waitFor(() => expect(h.calls.some((c) => c.tool === "set-state" && c.input.state === "review")).toBe(true))
    expect(h.state.nodes.wf1.state).toBe("working")
    fireEvent.click(r.getByRole("tab", { name: /Log/ }))
    await waitFor(() => expect(r.getByText(REJECTION)).toBeTruthy())
  })
})
