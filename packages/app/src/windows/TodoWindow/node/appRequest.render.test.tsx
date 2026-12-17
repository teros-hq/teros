/** The card of the app a task waits for, in its window (docs/specs/core/requests.md, PREQ-REQ-6). */
import { act, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import "../../../i18n"
import { renderWithTamagui } from "../../../test/renderWithTamagui"

const h = vi.hoisted(() => {
  const heard = new Map<string, Set<() => void>>()
  const state = { requestIds: ["req_1"] }
  const client = {
    on: (name: string, fn: () => void) =>
      void heard.set(name, (heard.get(name) ?? new Set()).add(fn)),
    off: (name: string, fn: () => void) => void heard.get(name)?.delete(fn),
    app: { subscribeTodo: async () => ({ userId: "u1" }) },
    workspace: { listMembers: async () => ({ members: [] }) },
    decision: { list: async () => ({ decisions: [] }) },
    appRequest: { ofTask: async () => ({ requestIds: state.requestIds }) },
  }
  const node = {
    nodeId: "n", parentId: null, text: "Write to the customers", description: "", instructions: "",
    kind: "task", project: null, context: null, tags: [], state: "blocked", blockedReason: "Gmail",
    blockedFrom: "working", allowedTransitions: [], progress: null, reportedProgress: null,
    input: null, output: null, hasInput: false, hasOutput: false, plannedFor: null, dayOrder: null,
    plannedTime: null, assignee: { kind: "agent", id: "iris" }, assignedAt: null, reviewer: null,
    completed: false, collapsed: false, position: 0, log: [], createdAt: 0, updatedAt: 0,
  }
  return { client, heard, node, state }
})
vi.mock("../../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../data/todoApi", () => ({
  callTodo: async (_app: string, tool: string) =>
    tool === "get-node" ? { node: h.node } : { tree: [] },
  TodoError: class extends Error {},
}))
vi.mock("../../../components/requests/LazyAppRequestCard", () => ({
  LazyAppRequestCard: ({ requestId }: { requestId: string }) => (
    <div data-testid="request">{requestId}</div>
  ),
}))

import { TodoNodeWindowContent } from "./TodoNodeWindowContent"

it("[PREQ-AC-6] the task shows the card in place of the box to reply, and no more once answered", async () => {
  const r = renderWithTamagui(
    <TodoNodeWindowContent workspaceId="ws1" appId="app1" nodeId="n" />,
  )
  await waitFor(() => expect(r.getByTestId("request").textContent).toBe("req_1"))
  expect(r.queryByPlaceholderText("Your reply")).toBeNull()
  h.state.requestIds = []
  await act(async () => {
    for (const fn of h.heard.get("app-request.changed") ?? []) fn()
  })
  expect(r.queryByTestId("request")).toBeNull()
})
