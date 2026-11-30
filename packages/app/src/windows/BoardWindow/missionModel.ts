/**
 * The Mission view of a project, as data (UTTV-REQ-10, UTTV-REQ-7): the counts
 * per state and the share done, what is running and what is blocked, who has
 * tasks in the project, and the points of the daily progress chart. Pure —
 * the view is MissionView. Everything is drawn from the same tasks the kanban
 * shows (kanbanColumns: every depth, no cancelled or archived task).
 */
import { descendants, type TreeIndex } from "../TodoWindow/model/tree"
import type { Assignee, TreeNode } from "../TodoWindow/model/types"
import type { ProjectDay } from "../TodoWindow/data/todoStore"
import { KANBAN_STATES, kanbanColumns, type KanbanState } from "./kanbanModel"

/** @spec UTTV-REQ-10 */
export interface MissionStatus {
  /** Tasks per state, in column order. */
  counts: Record<KanbanState, number>
  total: number
  /** done / total, 0 when there is no task. */
  shareDone: number
  /** Tasks with an agent turn in progress, in tree order. */
  running: TreeNode[]
  /** Tasks in `blocked`, in tree order. */
  blocked: TreeNode[]
  /** Every task, in tree order. */
  tasks: TreeNode[]
}

/** @spec UTTV-REQ-10 */
export function missionStatus(index: TreeIndex, projectId: string): MissionStatus {
  const columns = kanbanColumns(index, projectId)
  const counts = Object.fromEntries(KANBAN_STATES.map((s) => [s, 0])) as Record<KanbanState, number>
  for (const col of columns) counts[col.state] = col.cards.length
  // The columns' cards back in one list, in tree order.
  const shown = new Set(columns.flatMap((col) => col.cards.map((card) => card.node.nodeId)))
  const tasks = descendants(index, projectId).filter((n) => shown.has(n.nodeId))
  const total = tasks.length
  return {
    counts,
    total,
    shareDone: total > 0 ? counts.done / total : 0,
    running: tasks.filter((t) => t.running === true),
    blocked: tasks.filter((t) => t.state === "blocked"),
    tasks,
  }
}

/**
 * Who works in a project: the agents and people that are the assignee of at
 * least one task below it, in the order their first task appears in the tree,
 * each with its tasks and how many of them are open (not done).
 * @spec UTTV-REQ-7
 */
export interface ProjectAssignee {
  assignee: Assignee
  open: number
  tasks: TreeNode[]
}

/** @spec UTTV-REQ-7 */
export function projectAssignees(tasks: TreeNode[]): ProjectAssignee[] {
  const byKey = new Map<string, ProjectAssignee>()
  for (const task of tasks) {
    if (!task.assignee) continue
    const key = `${task.assignee.kind}:${task.assignee.id}`
    const entry = byKey.get(key) ?? { assignee: task.assignee, open: 0, tasks: [] }
    entry.tasks.push(task)
    if (task.state !== "done") entry.open++
    byKey.set(key, entry)
  }
  return Array.from(byKey.values())
}

/** One day of the progress chart. @spec UTTV-REQ-10 */
export interface BurnupPoint {
  /** UTC day, YYYY-MM-DD. */
  date: string
  /** Day of the month, for the axis. */
  day: number
  timestamp: number
  /** Tasks done at the end of the day. */
  cumulativeDone: number
  /** Tasks in the project at the end of the day. */
  totalAtDate: number
  /** Blocks recorded since the first day of the chart. */
  blockedByDep: number
}

/**
 * The points of the daily progress chart, from the daily statistics recorded
 * for the project (oldest day first) and today's numbers: the done and total
 * of each day are today's, less what was completed or created on the days
 * after it; the blocked line adds up the blocks of the window. No points when
 * the project has no task and nothing was recorded.
 * @spec UTTV-REQ-10
 */
export function burnupPoints(daily: ProjectDay[], total: number, done: number): BurnupPoint[] {
  if (daily.length === 0) return []
  if (total === 0 && daily.every((d) => d.tasksCreated === 0 && d.tasksCompleted === 0 && d.tasksBlocked === 0)) return []
  const points: BurnupPoint[] = []
  let createdAfter = 0
  let completedAfter = 0
  for (let i = daily.length - 1; i >= 0; i--) {
    const d = daily[i]
    const ts = Date.parse(`${d.date}T00:00:00Z`)
    points.unshift({
      date: d.date,
      day: new Date(ts).getUTCDate(),
      timestamp: ts,
      cumulativeDone: Math.max(0, done - completedAfter),
      totalAtDate: Math.max(0, total - createdAfter),
      blockedByDep: 0,
    })
    createdAfter += d.tasksCreated
    completedAfter += d.tasksCompleted
  }
  let blocked = 0
  daily.forEach((d, i) => {
    blocked += d.tasksBlocked
    points[i].blockedByDep = blocked
  })
  return points
}
