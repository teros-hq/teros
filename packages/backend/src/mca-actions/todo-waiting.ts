/**
 * The tasks that wait for a person: the questions of the blocked ones, the ones
 * to review and their own (docs/specs/client/waiting-for-you.md).
 *
 * Part of the todo capability (todo.ts): `todo_nodes` stays private to it.
 */
import { taskWaitsFor } from "@teros/shared"
import type { Db } from "mongodb"
import { waitingForAnswer } from "../services/task-waits"
import { archiveHiddenIds, assigneeOf, nodes, reviewerOf, stateOf, type TodoNode } from "./todo"
import { giverOf } from "./todo-log"

const FIELDS = {
  nodeId: 1,
  text: 1,
  kind: 1,
  state: 1,
  completed: 1,
  blockedReason: 1,
  blockedFrom: 1,
  pendingApprovals: 1,
  assignee: 1,
  assignedAt: 1,
  reviewer: 1,
  plannedFor: 1,
  dependencies: 1,
  log: 1,
  createdAt: 1,
  updatedAt: 1,
} as const

/** Archived tasks, the ones under an archived one, and the ones with an unfinished task before. */
async function notNow(db: Db, workspaceId: string, tasks: TodoNode[]): Promise<Set<string>> {
  const all = await nodes(db)
    .find(
      { workspaceId },
      { projection: { nodeId: 1, parentId: 1, archived: 1, kind: 1, state: 1, completed: 1 } },
    )
    .toArray()
  const out = archiveHiddenIds(all)
  const open = new Set(
    all.filter((n) => !["done", "cancelled"].includes(stateOf(n) ?? "done")).map((n) => n.nodeId),
  )
  for (const t of tasks) {
    if (t.dependencies?.some((id) => open.has(id))) out.add(t.nodeId)
  }
  return out
}

/** @spec WAIT-REQ-1 */
export async function waitingTasks(db: Db, workspaceId: string, userId: string) {
  const candidates = await nodes(db)
    .find(
      {
        workspaceId,
        $or: [
          { state: { $in: ["blocked", "review"] } },
          {
            "assignee.kind": "user",
            "assignee.id": userId,
            state: { $nin: ["done", "cancelled"] },
          },
        ],
      },
      { projection: FIELDS },
    )
    .toArray()
  const mine = candidates.filter((n) => {
    const state = stateOf(n)
    if (!state) return false
    const waits = taskWaitsFor({ state, assignee: assigneeOf(n), reviewer: reviewerOf(n) }, userId)
    // What an agent asks to use is a permission of its own.
    return waits === "asking" ? !n.pendingApprovals?.length : waits !== null
  })
  if (!mine.length) return []
  const [asked, later] = await Promise.all([
    waitingForAnswer(
      db,
      workspaceId,
      mine.map((n) => n.nodeId),
    ),
    notNow(
      db,
      workspaceId,
      mine.filter((n) => !["blocked", "review"].includes(stateOf(n) as string)),
    ),
  ])
  return mine
    .filter((n) => !asked.has(n.nodeId) && !later.has(n.nodeId))
    .map((n) => {
      const doer = assigneeOf(n)
      const state = stateOf(n)
      const base = { id: n.nodeId, workspaceId, nodeId: n.nodeId }
      const agentId = doer?.kind === "agent" ? doer.id : null
      if (state === "blocked")
        return {
          ...base,
          kind: "question" as const,
          agentId,
          since: n.updatedAt,
          stopped: true,
          title: n.blockedReason ?? n.text,
          task: n.text,
          returnsTo: n.blockedFrom ?? ("working" as const),
        }
      if (state === "review")
        return {
          ...base,
          kind: "review" as const,
          agentId,
          since: n.updatedAt,
          stopped: false,
          title: n.text,
        }
      return {
        ...base,
        kind: "task" as const,
        agentId: giverOf(n.log),
        since: n.assignedAt ?? n.createdAt,
        stopped: false,
        title: n.text,
        plannedFor: n.plannedFor ?? null,
      }
    })
}
