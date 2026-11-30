/**
 * The review conversation in the task detail (docs/specs/tasks/20261126_autoplay-only.md,
 * APO-REQ-6): shown next to the work conversation and opened on press.
 * The todo-list tool path (callTodo) and the client are mocked.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/node/reviewConversation
 */
import { fireEvent, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"
import { useTilingStore } from "../../../store/tilingStore"
import type { NodeDetail } from "../model/types"

const h = vi.hoisted(() => {
  const state = { nodes: {} as Record<string, Record<string, unknown>> }
  const client = {
    on: () => {},
    off: () => {},
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: { listMembers: async () => ({ members: [] }) },
  }
  const callTodo = async (_appId: string, tool: string, input: Record<string, unknown>) => {
    if (tool === "get-node") return { node: state.nodes[input.nodeId as string] }
    if (tool === "get-tree") return { tree: [] }
    return {}
  }
  const shown: Array<{ workspaceId: unknown; terminalId: string }> = []
  return { client, state, callTodo, shown }
})

vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../data/todoApi", () => ({
  callTodo: (...a: [string, string, Record<string, unknown>]) => h.callTodo(...a),
  TodoError: class extends Error {},
}))
vi.mock("../../TerminalWindow/terminalSessions", () => ({
  showTerminalSession: (workspaceId: unknown, terminalId: string) => h.shown.push({ workspaceId, terminalId }),
}))

function task(id: string, extra: Partial<NodeDetail> = {}): NodeDetail {
  return {
    nodeId: id, parentId: null, text: "Informe de octubre", description: "", instructions: "", kind: "task", project: null, context: null, tags: [], state: "review",
    blockedReason: null, allowedTransitions: [], progress: null, reportedProgress: null, input: null,
    output: { format: "markdown", markdown: "# Done" }, hasInput: false, hasOutput: true, plannedFor: null, dayOrder: null,
    plannedTime: null, assignee: { kind: "agent", id: "atlas" }, assignedAt: null, completed: false, collapsed: false, position: 0,
    log: [], createdAt: 0, updatedAt: 0, reviewer: { kind: "agent", id: "bea" }, ...extra,
  } as NodeDetail
}

async function open(nodeId: string) {
  const { TodoNodeWindowContent } = await import("./TodoNodeWindowContent")
  const r = renderWithTamagui(<TodoNodeWindowContent workspaceId="ws1" appId="app1" nodeId={nodeId} />)
  await waitFor(() => expect(r.getByRole("heading")).toBeTruthy())
  return r
}

const strip = (root: ParentNode) => root.querySelector('[data-tdx~="strip"]') as HTMLElement

beforeEach(() => {
  h.state.nodes = {}
  h.shown.length = 0
})

describe("review conversation chip", () => {
  it("[APO-AC-6] the detail lists the review conversation next to the work conversation, and choosing it opens it", async () => {
    h.state.nodes = { n1: task("n1", { channelId: "ch_work", reviewChannelId: "ch_review" }) as unknown as Record<string, unknown> }
    const r = await open("n1")
    const s = strip(r.container)
    const work = within(s).getByTestId("todo-detail-conversation")
    const review = within(s).getByTestId("todo-detail-review-conversation")
    expect(review.textContent).toBe("Review")
    // Next to the work conversation: the chip right after it, the strip's last.
    const chips = within(s).getAllByRole("button")
    expect(chips.indexOf(review)).toBe(chips.indexOf(work) + 1)
    expect(chips.at(-1)).toBe(review)

    const openWindow = vi.spyOn(useTilingStore.getState(), "openWindow").mockImplementation(() => "w_chat")
    fireEvent.click(review)
    expect(openWindow).toHaveBeenCalledWith("chat", { channelId: "ch_review" }, expect.objectContaining({ preview: true }))
    openWindow.mockRestore()
  })

  it("[APO-AC-8] no review conversation yet, no chip", async () => {
    h.state.nodes = { n2: task("n2", { channelId: "ch_work", reviewChannelId: null }) as unknown as Record<string, unknown> }
    const r = await open("n2")
    expect(within(strip(r.container)).queryByTestId("todo-detail-review-conversation")).toBeNull()
    expect(within(strip(r.container)).getByTestId("todo-detail-conversation")).toBeTruthy()
  })

  it("[APO-AC-6] a Claude Code reviewer's review session is what the chip shows and opens", async () => {
    h.state.nodes = {
      n3: task("n3", {
        reviewChannelId: null,
        runner: { kind: "claude-code", terminalId: "t_work", startedAt: 1, reviewTerminalId: "t_review" },
      }) as unknown as Record<string, unknown>,
    }
    const r = await open("n3")
    fireEvent.click(within(strip(r.container)).getByTestId("todo-detail-review-conversation"))
    expect(h.shown).toEqual([{ workspaceId: "ws1", terminalId: "t_review" }])
  })
})
