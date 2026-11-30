/**
 * The kanban view of the Tasks tree, as data: the tasks of a scope (a project,
 * a group or the whole workspace tree) sorted into one column per task state.
 * Pure — the view is KanbanView; what a drop means is scope/taskGestures.ts.
 */
import { isTask, kidsOf, type TreeIndex } from "../TodoWindow/model/tree"
import type { NodeState, TreeNode } from "../TodoWindow/model/types"

/**
 * The columns, in order: one per task state. `cancelled` has no column.
 * @spec UTTV-REQ-1
 */
export const KANBAN_STATES = ["planning", "pending", "working", "blocked", "review", "done"] as const
export type KanbanState = (typeof KANBAN_STATES)[number]

/** @spec UTTV-REQ-1 */
export interface KanbanCard {
  node: TreeNode
  /** The titles of the nodes between the scope and the task, outermost first ([] for a direct child of the scope). */
  path: string[]
}

/** @spec UTTV-REQ-1 */
export interface KanbanColumnData {
  state: KanbanState
  cards: KanbanCard[]
}

const isKanbanState = (s: NodeState | null): s is KanbanState => s != null && (KANBAN_STATES as readonly string[]).includes(s)

/** Whether the node or one of its ancestors is archived (reads hide what is below an archived node). */
export function isArchivedBranch(index: TreeIndex, id: string): boolean {
  const seen = new Set<string>()
  let cur: string | null = id
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const n = index.byId.get(cur)
    if (!n) return false
    if (n.archived) return true
    cur = n.parentId
  }
  return false
}

/**
 * The tasks of every depth below `scopeId` (null = the whole workspace tree),
 * by state, in tree order (depth first, by position). Cancelled tasks, archived
 * tasks and whatever sits below an archived node are left out.
 * @spec UTTV-REQ-1
 */
export function kanbanColumns(index: TreeIndex, scopeId: string | null): KanbanColumnData[] {
  const byState = new Map<KanbanState, KanbanCard[]>(KANBAN_STATES.map((s) => [s, []]))
  const seen = new Set<string>()
  const walk = (parentId: string | null, path: string[]) => {
    for (const n of kidsOf(index, parentId)) {
      if (seen.has(n.nodeId) || n.archived) continue
      seen.add(n.nodeId)
      if (isTask(n) && isKanbanState(n.state)) byState.get(n.state)!.push({ node: n, path })
      walk(n.nodeId, [...path, n.text])
    }
  }
  if (scopeId === null || (index.byId.has(scopeId) && !isArchivedBranch(index, scopeId))) walk(scopeId, [])
  return KANBAN_STATES.map((state) => ({ state, cards: byState.get(state)! }))
}

/** Every tag carried by the cards, sorted. */
export function kanbanTags(columns: KanbanColumnData[]): string[] {
  const tags = new Set<string>()
  for (const col of columns) for (const card of col.cards) for (const tag of card.node.tags) tags.add(tag)
  return Array.from(tags).sort()
}

/** The cards that pass the tag filter (any of) and the search (title, description, path, tags). */
export function filterCards(cards: KanbanCard[], tags: ReadonlySet<string>, query: string): KanbanCard[] {
  const q = query.trim().toLowerCase()
  if (tags.size === 0 && !q) return cards
  return cards.filter(({ node, path }) => {
    const own = node.tags
    if (tags.size > 0 && !own.some((tag) => tags.has(tag))) return false
    if (!q) return true
    return (
      node.text.toLowerCase().includes(q) ||
      node.description.toLowerCase().includes(q) ||
      path.some((p) => p.toLowerCase().includes(q)) ||
      own.some((tag) => tag.includes(q))
    )
  })
}
