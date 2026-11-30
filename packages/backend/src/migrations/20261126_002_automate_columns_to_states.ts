import type { Db, Document } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Automate — the board columns that Automate's stored configuration names
 * become task states (docs/specs/tasks/20261126_task-tree-external.md,
 * UTTX-REQ-2; column → state as UTT-REQ-18).
 *
 * After the unified task tree, an Automate step that creates a task creates a
 * node of the Tasks tree in a state. Two kinds of stored configuration still
 * name where the task lands by the id of a board column (`col_…`), which the
 * tree does not have:
 *
 *   1. `automate_starters` — `action.targetColumnId` of every `create-task`
 *      action;
 *   2. `flows` — `nodes[].data.targetColumn` of the action nodes (a string, or
 *      `{ columnId, name }`), and the same inside `executions.flowSnapshot`,
 *      which is the copy a running execution reads.
 *
 * This migration rewrites each of them to the state of that column, read from
 * `boards` (the column's slug: backlog → planning, todo → pending,
 * in_progress → working, blocked → blocked, review → review, done → done; any
 * other slug → pending).
 *
 * What it does with a value that names no column of any board keeps what the
 * board path did with it at run time:
 *
 *   - a starter with an empty column created its task in the board's first
 *     column (Backlog): it becomes `planning`. A starter with an unknown
 *     column id failed its execution: it is left as it is (it still fails,
 *     now because the value names no state);
 *   - an action node with an unknown column id fell back to the board's first
 *     column: its `targetColumn` is removed (no target = `planning`).
 *
 * `boards` is only read. Idempotent: a value that already is a state is left
 * alone, so a second run changes nothing.
 *
 * Self-contained on purpose (state names written out here): a migration
 * records what was done on the day it ran.
 *
 * @spec UTTX-REQ-2
 */

export const MIGRATION_NAME = '20261126_002_automate_columns_to_states'

const COLUMN_STATES: Record<string, string> = {
  backlog: 'planning',
  todo: 'pending',
  in_progress: 'working',
  blocked: 'blocked',
  review: 'review',
  done: 'done',
}

const STATES = new Set(['planning', 'pending', 'working', 'blocked', 'review', 'done', 'cancelled'])

export interface AutomateColumnsToStatesResult {
  columns: number
  startersRewritten: number
  /** Starters whose column names no column of any board: left as they are. */
  startersUnknown: number
  flowNodesRewritten: number
  /** Action nodes whose column names no column of any board: target removed. */
  flowNodesCleared: number
  snapshotNodesRewritten: number
  snapshotNodesCleared: number
}

/** Rewrite, in place, the `data.targetColumn` of the nodes; returns [rewritten, cleared]. */
function rewriteNodes(nodes: unknown, stateOfColumnId: Map<string, string>): [number, number] {
  let rewritten = 0
  let cleared = 0
  if (!Array.isArray(nodes)) return [0, 0]
  for (const node of nodes) {
    const data = (node as { data?: Record<string, unknown> } | null)?.data
    if (!data || typeof data !== 'object' || data.targetColumn === undefined || data.targetColumn === null) continue
    const target = data.targetColumn
    const isObject = typeof target === 'object'
    const value = isObject ? (target as { columnId?: unknown }).columnId : target
    if (typeof value === 'string' && (STATES.has(value) || Object.hasOwn(COLUMN_STATES, value))) continue
    const state = typeof value === 'string' ? stateOfColumnId.get(value) : undefined
    if (state === undefined) {
      delete data.targetColumn
      cleared++
    } else {
      data.targetColumn = isObject ? { columnId: state, name: state } : state
      rewritten++
    }
  }
  return [rewritten, cleared]
}

export async function migrateAutomateColumnsToStates(db: Db): Promise<AutomateColumnsToStatesResult> {
  // Every column of every board: its id → the state of its slug.
  const stateOfColumnId = new Map<string, string>()
  const boards = db.collection<Document>('boards').find({}, { projection: { _id: 0, columns: 1 } })
  for await (const board of boards) {
    for (const column of (board.columns ?? []) as Array<{ columnId?: unknown; slug?: unknown }>) {
      if (typeof column.columnId !== 'string') continue
      const slug = typeof column.slug === 'string' ? column.slug : ''
      stateOfColumnId.set(column.columnId, Object.hasOwn(COLUMN_STATES, slug) ? COLUMN_STATES[slug] : 'pending')
    }
  }

  const result: AutomateColumnsToStatesResult = {
    columns: stateOfColumnId.size,
    startersRewritten: 0,
    startersUnknown: 0,
    flowNodesRewritten: 0,
    flowNodesCleared: 0,
    snapshotNodesRewritten: 0,
    snapshotNodesCleared: 0,
  }

  // 1. create-task starters.
  const starters = db.collection<Document>('automate_starters')
  const createTask = starters.find(
    { 'action.type': 'create-task' },
    { projection: { _id: 1, starterId: 1, 'action.targetColumnId': 1 } },
  )
  for await (const starter of createTask) {
    const value = starter.action?.targetColumnId
    if (typeof value === 'string' && (STATES.has(value) || Object.hasOwn(COLUMN_STATES, value))) continue
    const state = value === '' || value === undefined || value === null ? 'planning' : stateOfColumnId.get(String(value))
    if (state === undefined) {
      result.startersUnknown++
      console.warn(`[Migration 20261126_002] starter ${starter.starterId}: column ${String(value)} is on no board, left as it is`)
      continue
    }
    await starters.updateOne({ _id: starter._id }, { $set: { 'action.targetColumnId': state } })
    result.startersRewritten++
  }

  // 2. Action nodes of the flows.
  const flows = db.collection<Document>('flows')
  for await (const flow of flows.find({ 'nodes.data.targetColumn': { $exists: true } }, { projection: { _id: 1, nodes: 1 } })) {
    const [rewritten, cleared] = rewriteNodes(flow.nodes, stateOfColumnId)
    if (rewritten + cleared === 0) continue
    await flows.updateOne({ _id: flow._id }, { $set: { nodes: flow.nodes } })
    result.flowNodesRewritten += rewritten
    result.flowNodesCleared += cleared
  }

  // 3. The copy of the flow each execution reads.
  const executions = db.collection<Document>('executions')
  const withSnapshot = executions.find(
    { 'flowSnapshot.nodes.data.targetColumn': { $exists: true } },
    { projection: { _id: 1, 'flowSnapshot.nodes': 1 } },
  )
  for await (const execution of withSnapshot) {
    const nodes = execution.flowSnapshot?.nodes
    const [rewritten, cleared] = rewriteNodes(nodes, stateOfColumnId)
    if (rewritten + cleared === 0) continue
    await executions.updateOne({ _id: execution._id }, { $set: { 'flowSnapshot.nodes': nodes } })
    result.snapshotNodesRewritten += rewritten
    result.snapshotNodesCleared += cleared
  }

  return result
}

const migration: Migration = {
  description:
    'Automate on the task tree: the board column ids stored in create-task starters and in the action nodes of ' +
    'flows (and of the flow snapshots of executions) become the task states of those columns.',

  async up(db: Db): Promise<void> {
    const r = await migrateAutomateColumnsToStates(db)
    console.log(
      `[Migration 20261126_002] ${r.columns} board column(s) read; ${r.startersRewritten} starter(s) rewritten` +
        (r.startersUnknown > 0 ? `, ${r.startersUnknown} with a column on no board left as they are` : '') +
        `; ${r.flowNodesRewritten} flow node(s) rewritten, ${r.flowNodesCleared} cleared; ` +
        `${r.snapshotNodesRewritten} snapshot node(s) rewritten, ${r.snapshotNodesCleared} cleared`,
    )
  },

  // The column ids are not kept: the board they belonged to is retired.
  async down(_db: Db): Promise<void> {},
}

export default migration
