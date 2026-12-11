import { fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import type { NodeDetail } from "../model/types"

const h = vi.hoisted(() => {
  const state = { nodes: {} as Record<string, Record<string, unknown>> }
  const responses: Array<[string, boolean]> = []
  const client = {
    on: () => {},
    off: () => {},
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: { listMembers: async () => ({ members: [] }) },
    respondToToolPermission: (requestId: string, granted: boolean) => {
      responses.push([requestId, granted])
    },
  }
  const callTodo = async (_appId: string, tool: string, input: Record<string, unknown>) => {
    const n = state.nodes[input.nodeId as string]
    if (tool === "get-node") return { node: n }
    if (tool === "get-tree") return { tree: [] }
    return {}
  }
  return { client, state, responses, callTodo }
})

vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../data/todoApi", () => ({
  callTodo: (...a: [string, string, Record<string, unknown>]) => h.callTodo(...a),
  TodoError: class extends Error {},
}))

function blocked(extra: Partial<NodeDetail> = {}): NodeDetail {
  return {
    nodeId: "t", parentId: null, text: "Implementar herramienta de terminal: hardware-bench", description: "", instructions: "",
    kind: "task", project: null, context: null, tags: [], state: "blocked",
    blockedReason: "Waiting for your approval to use filesystem_create-file, bash_bash", blockedFrom: "working",
    allowedTransitions: [], progress: null, reportedProgress: null, input: null, output: null, hasInput: false, hasOutput: false,
    plannedFor: null, dayOrder: null, plannedTime: null, assignee: { kind: "agent", id: "kai" }, assignedAt: null, reviewer: null,
    completed: false, collapsed: false, position: 0, log: [], createdAt: 0, updatedAt: 0, channelId: "ch_task", ...extra,
  } as NodeDetail
}

async function open() {
  const { TodoNodeWindowContent } = await import("./TodoNodeWindowContent")
  const r = renderWithTamagui(<TodoNodeWindowContent workspaceId="ws1" appId="app1" nodeId="t" />)
  await waitFor(() => expect(r.getByRole("heading")).toBeTruthy())
  return r
}

beforeEach(() => {
  h.responses.length = 0
  h.state.nodes = {}
})

describe("a task run waiting for an approval (TODOAP-REQ-41)", () => {
  it("[TODOAP-AC-58] the card names each tool and answers the approval, instead of asking for a reply", async () => {
    h.state.nodes = {
      t: blocked({
        pendingApprovals: [
          { requestId: "perm_1", toolName: "filesystem_create-file" },
          { requestId: "perm_2", toolName: "bash_bash" },
        ],
      }) as unknown as Record<string, unknown>,
    }
    const r = await open()

    expect(r.getByText("Blocked · waiting for your approval")).toBeTruthy()
    expect(r.getByText("filesystem_create-file")).toBeTruthy()
    expect(r.getByText("bash_bash")).toBeTruthy()
    expect(r.queryByText("Reply and continue")).toBeNull()

    const rows = r.getAllByTestId("todo-approval")
    fireEvent.click(rows[0].querySelector('[role="button"]:last-child') as Element)
    fireEvent.click(rows[1].querySelector('[role="button"]') as Element)

    expect(h.responses).toEqual([
      ["perm_1", true],
      ["perm_2", false],
    ])
  })

  it("[TODOAP-AC-58] a task blocked on a question keeps the reply box", async () => {
    h.state.nodes = { t: blocked({ blockedReason: "Which client?", pendingApprovals: [] }) as unknown as Record<string, unknown> }
    const r = await open()

    expect(r.getByText("Blocked · waiting for your reply")).toBeTruthy()
    expect(r.getByText("Reply and continue")).toBeTruthy()
    expect(r.queryAllByTestId("todo-approval")).toHaveLength(0)
  })
})
