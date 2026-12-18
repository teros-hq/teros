/**
 * A task that waits for an answer of a person: a decision (DECI-REQ-4) or an
 * app (PREQ-REQ-3). Asking blocks it, and only the answer sends it back to
 * where it was.
 */
import type { Db, Filter } from "mongodb"
import { COLLECTIONS, collection, workspaceFilter } from "../db"
import { getMcaActionDeps } from "../mca-actions"
import { nodes, type TodoNode, writeStateTransition } from "../mca-actions/todo"
import { type LogActor, pushLogEntry } from "../mca-actions/todo-log"
import type { AppRequestRecord } from "./app-requests/app-request-record"
import type { DecisionRecord } from "./decisions/decision-record"
import type { TodoAutoplayService } from "./todo-autoplay-service"
import {
  actorFromLogActor,
  emitTaskBlocked,
  emitTaskStarted,
  emitTaskStateChanged,
} from "./todo-event-emitters"

/**
 * Of these tasks, the ones that wait for an open decision or an app.
 * @spec DECI-REQ-4, PREQ-REQ-3, WAIT-REQ-1
 */
export async function waitingForAnswer(
  db: Db,
  workspaceId: string,
  nodeIds: string[],
): Promise<Set<string>> {
  const [decisions, apps] = await Promise.all([
    collection<DecisionRecord>(db, COLLECTIONS.decisions)
      .find(
        workspaceFilter<DecisionRecord>(workspaceId, {
          status: "proposed",
          "origin.nodeId": { $in: nodeIds },
        } as Filter<DecisionRecord>),
        { projection: { "origin.nodeId": 1 } },
      )
      .toArray(),
    collection<AppRequestRecord>(db, COLLECTIONS.appRequests)
      .find(
        workspaceFilter<AppRequestRecord>(workspaceId, {
          status: "open",
          "askers.nodeId": { $in: nodeIds },
        } as Filter<AppRequestRecord>),
        { projection: { "askers.nodeId": 1 } },
      )
      .toArray(),
  ])
  const asked = new Set(nodeIds)
  return new Set(
    [...decisions.map((d) => d.origin.nodeId), ...apps.flatMap((r) => r.askers.map((a) => a.nodeId))]
      .filter((id): id is string => id !== null && asked.has(id)),
  )
}

/** Nothing happens to a task that is already stopped. @spec DECI-REQ-4, PREQ-REQ-3 */
export async function blockTask(
  db: Db,
  autoplay: TodoAutoplayService,
  workspaceId: string,
  nodeId: string,
  reason: string,
  actor: LogActor,
): Promise<void> {
  const node = await nodes(db).findOne({
    workspaceId,
    nodeId,
    state: { $in: ["working", "review"] },
  })
  if (!node) return
  const blocked = await writeStateTransition(db, workspaceId, node, "blocked", { reason, actor })
  if (!blocked) return
  await autoplay.broadcastNodeChanged(workspaceId, blocked, "set-state")
  const subs = getMcaActionDeps().todoSubscriptions
  if (subs)
    emitTaskBlocked(
      subs,
      workspaceId,
      blocked,
      node.state as string,
      reason,
      actorFromLogActor(actor),
    )
}

/** Null when a person moved the task while it waited: the answer then only reaches the conversation. */
export async function unblockTask(
  db: Db,
  autoplay: TodoAutoplayService,
  workspaceId: string,
  nodeId: string,
  text: string,
  userId: string,
): Promise<TodoNode | null> {
  const node = await nodes(db).findOne({ workspaceId, nodeId, state: "blocked" })
  if (!node?.blockedFrom) return null
  const actor: LogActor = { kind: "user", id: userId }
  await pushLogEntry(db, workspaceId, nodeId, `Reply: ${text}`, actor)
  const updated = await writeStateTransition(db, workspaceId, node, node.blockedFrom, { actor })
  if (!updated) return null
  await autoplay.broadcastNodeChanged(workspaceId, updated, "set-state")
  const subs = getMcaActionDeps().todoSubscriptions
  if (subs && updated.state === "working")
    emitTaskStarted(subs, workspaceId, updated, "blocked", actorFromLogActor(actor))
  else if (subs)
    emitTaskStateChanged(
      subs,
      workspaceId,
      updated,
      "blocked",
      updated.state as string,
      actorFromLogActor(actor),
      {},
    )
  return updated
}

/**
 * The slot a task goes back to. A review goes on in the reviewer's
 * conversation, outside the slots of the agent that works the task.
 */
export function slotOf(
  task: TodoNode | null,
  workspaceId: string,
): { workspaceId: string; nodeId: string; agentId: string | null } | undefined {
  if (task?.state !== "working") return undefined
  const agentId = task.assignee?.kind === "agent" ? task.assignee.id : null
  return { workspaceId, nodeId: task.nodeId, agentId }
}
