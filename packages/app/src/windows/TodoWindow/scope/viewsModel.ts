/**
 * The workspace views of the Tasks window as data: For you (TASKW-REQ-4),
 * Team now (TASKW-REQ-5) and the Projects cards (TASKW-REQ-6). Pure.
 */
import type { ProjectSummary } from "../data/todoStore"
import { isTask, kidsOf, type TreeIndex } from "../model/tree"
import type { NodeState, TreeNode } from "../model/types"

/** @spec TASKW-REQ-4 */
export interface ForYouGroups {
  /** Blocked tasks whose reviewer is the person, and blocked agent tasks with no reviewer. */
  asking: TreeNode[]
  /** Tasks in review whose reviewer is the person, and agent tasks in review with no reviewer. */
  review: TreeNode[]
  /** The person's own tasks that are not done, cancelled, blocked or in review. */
  mine: TreeNode[]
}

/** The tasks of the workspace in tree order, archived ones and whatever sits below them left out. */
function liveTasks(index: TreeIndex): TreeNode[] {
  const out: TreeNode[] = []
  const walk = (parentId: string | null) => {
    for (const n of kidsOf(index, parentId)) {
      if (n.archived) continue
      if (isTask(n)) out.push(n)
      walk(n.nodeId)
    }
  }
  walk(null)
  return out
}

/**
 * What waits for the person viewing, in the three groups of For you.
 * @spec TASKW-REQ-4
 */
export function forYouGroups(index: TreeIndex, me: string | null): ForYouGroups {
  const tasks = me ? liveTasks(index) : []
  const isMe = (a: TreeNode["assignee"] | undefined) => !!a && a.kind === "user" && a.id === me
  const waitsOnMe = (n: TreeNode) => isMe(n.reviewer) || (n.assignee?.kind === "agent" && !n.reviewer)
  return {
    asking: tasks.filter((n) => n.state === "blocked" && waitsOnMe(n)),
    review: tasks.filter((n) => n.state === "review" && waitsOnMe(n)),
    mine: tasks.filter(
      (n) => isMe(n.assignee) && n.state !== "done" && n.state !== "cancelled" && n.state !== "blocked" && n.state !== "review",
    ),
  }
}

/** @spec TASKW-REQ-5 */
export interface TeamMember {
  id: string
  name: string
  avatarUrl?: string
  /** The tasks it is working on, in tree order; [] = Free. */
  working: TreeNode[]
}

/**
 * Each agent of the workspace with the tasks it is working on.
 * @spec TASKW-REQ-5
 */
export function teamNow(index: TreeIndex, agents: Array<{ id: string; name: string; avatarUrl?: string }>): TeamMember[] {
  const tasks = liveTasks(index).filter((n) => n.state === "working" && n.assignee?.kind === "agent")
  return agents.map((a) => ({ ...a, working: tasks.filter((n) => n.assignee!.id === a.id) }))
}

/** The bar's segments, in state order (cancelled tasks left out, as the kanban does). */
export const CARD_STATES: readonly NodeState[] = ["planning", "pending", "working", "blocked", "review", "done"]

/** @spec TASKW-REQ-6 */
export interface ProjectCard {
  project: ProjectSummary
  /** Tasks per state in CARD_STATES order, with their share of the bar (0..1). */
  segments: Array<{ state: NodeState; count: number; share: number }>
  /** Whole percent of the tasks that are done. */
  percentDone: number
  blocked: number
}

/** @spec TASKW-REQ-6 */
export function projectCard(project: ProjectSummary): ProjectCard {
  const total = CARD_STATES.reduce((n, s) => n + project.counts[s], 0)
  return {
    project,
    segments: CARD_STATES.filter((s) => project.counts[s] > 0).map((s) => ({ state: s, count: project.counts[s], share: project.counts[s] / total })),
    percentDone: total ? Math.round((100 * project.counts.done) / total) : 0,
    blocked: project.counts.blocked,
  }
}

/**
 * The project cards: every project that is not archived, nested ones
 * included, in tree order; the archived ones apart, for the closed group.
 * @spec TASKW-REQ-6
 */
export function projectCards(projects: ProjectSummary[]): { active: ProjectCard[]; archived: ProjectCard[] } {
  return {
    active: projects.filter((p) => !p.archived).map(projectCard),
    archived: projects.filter((p) => p.archived).map(projectCard),
  }
}

