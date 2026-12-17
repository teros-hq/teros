/**
 * The live work of a workspace for the Agent Apps bound to `app.teros.core`:
 * its open tasks, those closed lately, its open decisions and those in force.
 * Read at the moment of the call; nothing is kept
 * (docs/specs/agent-apps/20261213_agent-app-live-work.md).
 */
import { recommendedValue, taskWaitsFor, type WaitsFor, workLink } from "@teros/shared"
import type { Db } from "mongodb"
import { canAccessWorkspace } from "../auth/workspace-access"
import { COLLECTIONS, collection } from "../db"
import { archiveHiddenIds, completedAtOf, isContainer, stateOf, type TodoNode } from "../mca-actions/todo"
import type { DecisionRecord } from "./decisions/decision-record"
import type { DecisionService } from "./decisions/decision-service"

/**
 * The SDK of the apps cuts the result of a tool at 50,000 characters, and an
 * answer cut in half cannot be read: the whole of it stays under that.
 * @spec AAWORK-REQ-7
 */
export const MAX_ANSWER_CHARS = 48_000
/** @spec AAWORK-REQ-7 */
export const MAX_DECISIONS = 200
/** @spec AAWORK-REQ-2 */
export const MAX_CLOSED_BACK_MS = 31 * 24 * 60 * 60 * 1000
/** A state change is looked for in this many of a task's last log entries. */
const LOG_TAIL = 20
/** More open questions than anybody can have waiting: a bound for the read. */
const OPEN_DECISIONS_READ = 1000

/** Who does, proposes or decides something; with no name when they are gone. */
export interface LivePerson {
  kind: "user" | "agent"
  id: string
  name: string
}

/** @spec AAWORK-REQ-2 */
export interface LiveTask {
  id: string
  title: string
  state: string
  /** An agent is on it at this moment, working or reviewing. */
  agentWorking: boolean
  assignee: LivePerson | null
  reviewer: LivePerson | null
  blockedReason: string | null
  expectedOutput: string | null
  /** `YYYY-MM-DD` */
  plannedFor: string | null
  createdAt: number
  stateChangedAt: number
  closedAt: number | null
  /** @spec AAWORK-REQ-4 */
  waitsForViewer: WaitsFor | null
  link: string
}

/** @spec AAWORK-REQ-3 */
export interface LiveDecision {
  id: string
  status: "open" | "in-force"
  question: string
  /** The recommended answer in words; null when nobody was asked. */
  recommended: string | null
  /** What was decided. On an open one it can still be undone, until `settlesAt`. */
  decided: { answer: string; result: string; by: LivePerson; at: number; settlesAt: number } | null
  why: string
  topic: string | null
  proposedBy: LivePerson
  /** The task it stops, when the viewer may open where it comes from. */
  taskId: string | null
  createdAt: number
  resolvedAt: number | null
  /** @spec AAWORK-REQ-4 */
  waitsForViewer: boolean
  link: string
}

export interface LiveWork {
  now: number
  tasks: LiveTask[]
  decisions: LiveDecision[]
  /** How many did not fit. @spec AAWORK-REQ-7 */
  leftOut: { tasks: number; decisions: number }
}

export interface LiveWorkQuery {
  workspaceId: string
  /** Who looks; null when nobody does (an agent's call). */
  viewerId: string | null
  /** Closed tasks since this moment; none when absent. */
  closedSince?: number
}

/** When the task last changed state: its log says so, or it has not changed since it was created. */
function stateChangedAtOf(node: TodoNode): number {
  const log = Array.isArray(node.log) ? node.log : []
  const change = [...log].reverse().find((entry) => /^[a-z]+ → [a-z]+/.test(entry.text))
  if (change) return change.timestamp
  return completedAtOf(node) ?? (log.length < LOG_TAIL ? node.createdAt : node.updatedAt)
}

type Item = { task: LiveTask } | { decision: LiveDecision }

/** Those that wait for the viewer first, then what is being worked on, then the newest. @spec AAWORK-REQ-7 */
const placeOf = (item: Item): [rank: number, when: number] =>
  "task" in item
    ? [item.task.waitsForViewer ? 0 : item.task.agentWorking ? 1 : 2, item.task.stateChangedAt]
    : [item.decision.waitsForViewer ? 0 : 2, item.decision.resolvedAt ?? item.decision.createdAt]

/** What fits in an answer, the most important first. @spec AAWORK-REQ-7 */
function fit(tasks: LiveTask[], decisions: LiveDecision[]): Pick<LiveWork, "tasks" | "decisions"> {
  const items: Item[] = [...tasks.map((task) => ({ task })), ...decisions.map((decision) => ({ decision }))]
  const placed = items
    .map((item) => ({ item, place: placeOf(item) }))
    .sort((a, b) => a.place[0] - b.place[0] || b.place[1] - a.place[1])
  const shown: Pick<LiveWork, "tasks" | "decisions"> = { tasks: [], decisions: [] }
  let left = MAX_ANSWER_CHARS
  for (const { item } of placed) {
    left -= JSON.stringify("task" in item ? item.task : item.decision).length + 1
    if (left < 0) break
    if ("task" in item) shown.tasks.push(item.task)
    else shown.decisions.push(item.decision)
  }
  return shown
}

const person = (who: TodoNode["assignee"]): LivePerson | null => (who ? { kind: who.kind, id: who.id, name: "" } : null)

async function liveTasks(db: Db, appUrl: string, now: number, query: LiveWorkQuery): Promise<LiveTask[]> {
  const { workspaceId, viewerId } = query
  const nodes = (await collection<TodoNode>(db, COLLECTIONS.todoNodes)
    .find(
      { workspaceId },
      {
        projection: {
          _id: 0,
          nodeId: 1,
          parentId: 1,
          kind: 1,
          text: 1,
          state: 1,
          completed: 1,
          archived: 1,
          assignee: 1,
          reviewer: 1,
          running: 1,
          reviewRunning: 1,
          blockedReason: 1,
          expectedOutput: 1,
          plannedFor: 1,
          createdAt: 1,
          updatedAt: 1,
          completedAt: 1,
          log: { $slice: -LOG_TAIL },
        },
      },
    )
    .toArray()) as TodoNode[]

  const hidden = archiveHiddenIds(nodes)
  const closedFrom =
    query.closedSince === undefined ? Number.POSITIVE_INFINITY : Math.max(query.closedSince, now - MAX_CLOSED_BACK_MS)
  const tasks: LiveTask[] = []
  for (const node of nodes) {
    if (isContainer(node) || hidden.has(node.nodeId)) continue
    const state = stateOf(node) as string
    const closedAt = completedAtOf(node)
    if (closedAt !== null && closedAt < closedFrom) continue
    const assignee = person(node.assignee)
    const reviewer = person(node.reviewer)
    tasks.push({
      id: node.nodeId,
      title: node.text,
      state,
      agentWorking: node.running === true || node.reviewRunning === true,
      assignee,
      reviewer,
      blockedReason: node.blockedReason ?? null,
      expectedOutput: node.expectedOutput ? (node.expectedOutput.description ?? node.expectedOutput.format) : null,
      plannedFor: node.plannedFor ?? null,
      createdAt: node.createdAt,
      stateChangedAt: stateChangedAtOf(node),
      closedAt,
      waitsForViewer: taskWaitsFor({ state, assignee, reviewer }, viewerId),
      link: workLink(appUrl, { kind: "task", workspaceId, id: node.nodeId }),
    })
  }
  return tasks
}

/** The recommended answer as a person reads it. */
function recommendedWords(ask: DecisionRecord["ask"]): string | null {
  if (!ask) return null
  if (ask.kind === "yes-no") return ask[ask.recommended].label
  if (ask.kind === "amount") return `${ask.recommended} ${ask.unit}`
  const value = recommendedValue(ask)
  return Array.isArray(value) ? value.join(", ") : String(value)
}

async function liveDecisions(
  decisions: DecisionService,
  appUrl: string,
  { workspaceId, viewerId }: LiveWorkQuery,
): Promise<{ shown: LiveDecision[]; total: number }> {
  const [open, inForce, topics] = await Promise.all([
    decisions.list(workspaceId, { status: ["proposed"], limit: OPEN_DECISIONS_READ }),
    decisions.inForce(workspaceId, MAX_DECISIONS),
    decisions.topics(workspaceId),
  ])
  const topicName = new Map(topics.map((t) => [t.topicId, t.name]))
  const common = (record: DecisionRecord) => ({
    id: record.decisionId,
    question: record.question,
    recommended: recommendedWords(record.ask),
    decided: record.answer
      ? {
          answer: record.answer.decided,
          result: record.answer.result,
          by: { kind: record.answer.by.kind, id: record.answer.by.id, name: "" },
          at: record.answer.at.getTime(),
          settlesAt: record.answer.settlesAt.getTime(),
        }
      : null,
    why: record.context,
    topic: (record.topicId && topicName.get(record.topicId)) || null,
    proposedBy: { kind: record.proposedBy.kind, id: record.proposedBy.id, name: "" },
    createdAt: record.createdAt.getTime(),
    resolvedAt: record.resolvedAt?.getTime() ?? null,
    link: workLink(appUrl, { kind: "decision", workspaceId, id: record.decisionId }),
  })
  const shown: LiveDecision[] = []
  for (const record of open) {
    // The register says what this person may open and answer (DECI-REQ-5, DECI-REQ-12).
    const card = viewerId ? await decisions.card(record, viewerId) : null
    shown.push({
      ...common(record),
      status: "open",
      taskId: card?.origin?.nodeId ?? null,
      waitsForViewer: !!card?.canAnswer && !card.answer && !card.agentReading,
    })
  }
  for (const record of inForce.decisions) {
    shown.push({ ...common(record), status: "in-force", taskId: null, waitsForViewer: false })
  }
  return { shown, total: open.length + inForce.total }
}

/** Fill in the names of those that are answered, each read once. */
async function nameThem(db: Db, people: LivePerson[]): Promise<void> {
  const idsOf = (kind: LivePerson["kind"]) => [...new Set(people.filter((p) => p.kind === kind).map((p) => p.id))]
  const [agents, users] = await Promise.all([
    collection(db, COLLECTIONS.agents)
      .find({ agentId: { $in: idsOf("agent") } }, { projection: { agentId: 1, fullName: 1, name: 1 } })
      .toArray(),
    collection(db, COLLECTIONS.users)
      .find({ userId: { $in: idsOf("user") } }, { projection: { userId: 1, "profile.displayName": 1 } })
      .toArray(),
  ])
  const names = new Map<string, string>([
    ...agents.map((a): [string, string] => [`agent:${a.agentId}`, String(a.fullName || a.name || "")]),
    ...users.map((u): [string, string] => [`user:${u.userId}`, String(u.profile?.displayName ?? "")]),
  ])
  for (const p of people) p.name = names.get(`${p.kind}:${p.id}`) ?? ""
}

/** Null when there is no such workspace. @spec AAWORK-REQ-1 */
export async function readLiveWork(
  deps: { db: Db; decisions: DecisionService; appUrl: string },
  query: LiveWorkQuery,
): Promise<LiveWork | null> {
  const { db, decisions, appUrl } = deps
  const workspace = await collection(db, COLLECTIONS.workspaces).findOne({ workspaceId: query.workspaceId })
  if (!workspace) return null
  // Somebody who is no longer of the workspace is nobody here.
  const viewerId =
    query.viewerId && (await canAccessWorkspace(db, query.viewerId, query.workspaceId)) ? query.viewerId : null
  const now = Date.now()
  const asked = { ...query, viewerId }
  const [tasks, found] = await Promise.all([
    liveTasks(db, appUrl, now, asked),
    liveDecisions(decisions, appUrl, asked),
  ])
  await nameThem(
    db,
    [
      ...tasks.flatMap((t) => [t.assignee, t.reviewer]),
      ...found.shown.flatMap((d) => [d.proposedBy, d.decided?.by]),
    ].filter((p): p is LivePerson => !!p),
  )
  const shown = fit(tasks, found.shown)
  return {
    now,
    ...shown,
    leftOut: { tasks: tasks.length - shown.tasks.length, decisions: found.total - shown.decisions.length },
  }
}
