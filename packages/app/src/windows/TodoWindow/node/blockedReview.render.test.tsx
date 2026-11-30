/**
 * Tasks — a review can be blocked, and comes back to review when unblocked
 * (docs/specs/tasks/20261126_autoplay-only.md, APO-REQ-8 / APO-AC-9, APO-AC-10).
 * The detail's action bar, reply box and the gestures every view (Board drop,
 * state chip) decides through. The todo-list tool path (callTodo) and the
 * client are mocked.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/node/blockedReview
 */
import { fireEvent, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { allowedTransitionsOf } from "../model/states"
import { buildIndex } from "../model/tree"
import type { NodeDetail } from "../model/types"
import { decideMove, gestureWrite } from "../scope/taskGestures"

const h = vi.hoisted(() => {
  const state = { nodes: {} as Record<string, Record<string, unknown>> }
  const calls: Array<{ tool: string; input: Record<string, unknown> }> = []
  const client = {
    on: () => {},
    off: () => {},
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: { listMembers: async () => ({ members: [] }) },
  }
  const callTodo = async (_appId: string, tool: string, input: Record<string, unknown>) => {
    calls.push({ tool, input })
    const n = state.nodes[input.nodeId as string]
    if (tool === "get-node") return { node: n }
    if (tool === "get-tree") return { tree: [] }
    return {}
  }
  return { client, state, calls, callTodo }
})

vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../data/todoApi", () => ({
  callTodo: (...a: [string, string, Record<string, unknown>]) => h.callTodo(...a),
  TodoError: class extends Error {},
}))

function task(id: string, extra: Partial<NodeDetail> = {}): NodeDetail {
  return {
    nodeId: id, parentId: null, text: "Landing de precios", description: "", instructions: "", kind: "task", project: null, context: null, tags: [], state: "review",
    blockedReason: null, blockedFrom: null, allowedTransitions: [], progress: null, reportedProgress: null, input: null,
    output: { format: "markdown", markdown: "# Done" }, hasInput: false, hasOutput: true, plannedFor: null, dayOrder: null,
    plannedTime: null, assignee: { kind: "agent", id: "atlas" }, assignedAt: null, reviewer: { kind: "agent", id: "iris" },
    completed: false, collapsed: false, position: 0, log: [], createdAt: 0, updatedAt: 0, ...extra,
  }
}

async function open(nodeId: string) {
  const { TodoNodeWindowContent } = await import("./TodoNodeWindowContent")
  const r = renderWithTamagui(<TodoNodeWindowContent workspaceId="ws1" appId="app1" nodeId={nodeId} />)
  await waitFor(() => expect(r.getByRole("heading")).toBeTruthy())
  return r
}

const setStates = () => h.calls.filter((c) => c.tool === "set-state").map((c) => c.input)
const REASON = "What’s missing to continue?"
const REPLY = "Your reply"

beforeEach(() => {
  h.calls.length = 0
  h.state.nodes = {}
})

describe("a review can be blocked (APO-REQ-8)", () => {
  it("[APO-AC-9] a review task offers Block in the action bar; its reason box sends set-state blocked with the reason", async () => {
    h.state.nodes = { r: task("r") as unknown as Record<string, unknown> }
    const r = await open("r")
    const bar = r.getByTestId("todo-action-bar")
    fireEvent.click(within(bar).getByText("Block"))
    const field = await waitFor(() => r.getByLabelText(REASON))
    expect(setStates()).toEqual([])
    fireEvent.change(field, { target: { value: "The reviewer needs the pricing sheet" } })
    // The reason box's own Block (the bar's Block only opens the box).
    const submit = r.getAllByRole("button", { name: "Block" }).find((el) => !bar.contains(el))!
    fireEvent.click(submit)
    await waitFor(() =>
      expect(setStates()).toEqual([{ nodeId: "r", state: "blocked", reason: "The reviewer needs the pricing sheet" }]),
    )
  })

  it("[APO-AC-9] review → blocked is an allowed move in every view (state chip, Board drop): it asks for the reason", () => {
    const index = buildIndex([])
    expect(allowedTransitionsOf({ state: "review", blockedFrom: null })).toContain("blocked")
    expect(decideMove(index, { nodeId: "r", state: "review", blockedFrom: null, assignee: null }, "blocked")).toEqual({ kind: "askReason" })
    expect(gestureWrite("r", "blocked", { kind: "askReason" }, { reason: "Waiting" })).toEqual({
      tool: "set-state",
      input: { nodeId: "r", state: "blocked", reason: "Waiting" },
    })
  })
})

describe("unblocking returns the task to the state it was blocked from (APO-REQ-8)", () => {
  it("[APO-AC-10] blocked from review: Reply and continue sends it back to review with the reply; the box says so", async () => {
    h.state.nodes = {
      b: task("b", { state: "blocked", blockedFrom: "review", blockedReason: "The review could not be started with Iris" }) as unknown as Record<string, unknown>,
    }
    const r = await open("b")
    const field = await waitFor(() => r.getByPlaceholderText(REPLY))
    expect(r.getByText("Replying moves it back to In review")).toBeTruthy()
    fireEvent.change(field, { target: { value: "Iris is back, try again" } })
    fireEvent.click(r.getByText("Reply and continue").closest("[role=button]")!)
    await waitFor(() => expect(setStates()).toEqual([{ nodeId: "b", state: "review", reply: "Iris is back, try again" }]))
  })

  it("[APO-AC-10] blocked from working: Reply and continue still sends it back to working", async () => {
    h.state.nodes = {
      w: task("w", { state: "blocked", blockedFrom: "working", blockedReason: "Which VAT rate?", output: null, hasOutput: false }) as unknown as Record<string, unknown>,
    }
    const r = await open("w")
    const field = await waitFor(() => r.getByPlaceholderText(REPLY))
    expect(r.getByText("Replying moves it back to In progress")).toBeTruthy()
    fireEvent.change(field, { target: { value: "Use 21%" } })
    fireEvent.click(r.getByText("Reply and continue").closest("[role=button]")!)
    await waitFor(() => expect(setStates()).toEqual([{ nodeId: "w", state: "working", reply: "Use 21%" }]))
  })

  it("[APO-AC-10] the Board drop and the state chip follow the same rule: a task blocked from review unblocks only to review", () => {
    const index = buildIndex([])
    const fromReview = { nodeId: "b", state: "blocked" as const, blockedFrom: "review" as const, assignee: null }
    const fromWorking = { nodeId: "w", state: "blocked" as const, blockedFrom: "working" as const, assignee: null }
    expect(allowedTransitionsOf(fromReview)).toEqual(["review", "planning", "cancelled"])
    expect(allowedTransitionsOf(fromWorking)).toEqual(["working", "planning", "cancelled"])
    expect(decideMove(index, fromReview, "review")).toEqual({ kind: "askReply" })
    expect(decideMove(index, fromReview, "working")).toEqual({
      kind: "refused",
      from: "blocked",
      to: "working",
      allowed: ["review", "planning", "cancelled"],
    })
    expect(gestureWrite("b", "review", { kind: "askReply" }, { reply: "Go" })).toEqual({
      tool: "set-state",
      input: { nodeId: "b", state: "review", reply: "Go" },
    })
    expect(decideMove(index, fromWorking, "working")).toEqual({ kind: "askReply" })
    expect(decideMove(index, fromWorking, "review").kind).toBe("refused")
  })
})
