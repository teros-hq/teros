import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateAppId } from '@teros/core'
import { FormFieldSchema, FormValuesSchema } from '@teros/shared'
import type { Db, Document } from 'mongodb'
import { createInstallPermissions } from '../types/permissions.js'
import type { Migration } from './types.js'

/**
 * Unified task tree — every project and board task moves into the Tasks tree
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-17..22, UTT-REQ-24,
 * UTT-NFR-1, UTT-NFR-2).
 *
 * What it does, in this order:
 *
 *   1. Backfills the two fields the unified tree reads as required on the
 *      nodes that already exist: `tags: []` on every task (UTT-REQ-6) and
 *      `unarchivedAt: null` on every node (UTT-REQ-23).
 *   2. For every project, writes a node of kind `project` at the root of the
 *      project's workspace, after the nodes already there, and for every task
 *      of its board a task node under it. Ids are kept: the project's id and
 *      the task's id are the node ids (UTT-REQ-17). Columns become states
 *      (UTT-REQ-18) and the task carries what UTT-REQ-19 lists.
 *   3. Verifies, per workspace, that the number of project nodes equals the
 *      number of projects and the number of task nodes equals the number of
 *      board tasks. On any difference it logs the workspace and both counts
 *      and THROWS: the migration runner aborts the boot (UTT-REQ-22).
 *   4. Leaves a Tasks autoplay runner for every agent that had play on in a
 *      project, with `pickUnplanned` on: migrated tasks have no planned day
 *      (UTT-REQ-20, UTT-REQ-19).
 *   5. Removes the installs and grants of the two board apps and gives each
 *      agent that had one access to `mca.teros.todo-list` in the same
 *      workspace (UTT-REQ-21).
 *   6. Rewrites saved window layouts that hold a `board` window by board id
 *      to the id of that board's project (UTT-REQ-21).
 *   7. Drops the `boardId_date_unique` index of `board_daily_stats`: the
 *      statistics are keyed by workspace, project and day from now on
 *      (UTT-REQ-14; src/db/indexes.ts declares the new unique index).
 *   8. Writes, for every board subscription, a tree subscription of the same
 *      subscriber limited to the node of the board's project, with the tree
 *      events the board events correspond to (UTT-REQ-24).
 *
 * ## It never touches the old collections
 *
 * `projects`, `boards`, `tasks` and `agent_project_relationships` are only
 * read (UTT-REQ-22). `board_events` is read too, to find when a task entered
 * its done column, and `board_subscriptions` to write the tree subscriptions.
 *
 * ## Idempotency
 *
 * A node is inserted only when its workspace has no node with that id. A node
 * found with the id, the kind and the creation time the migration would
 * write is one it wrote before; anything else under that id is a collision
 * that leaves the source without its node, which the verification reports.
 * Runners, grants and layouts are written only when missing / still in the
 * old form. A tree subscription keeps the id of its board subscription and is
 * written only when no tree subscription has that id. A second run therefore
 * creates nothing.
 *
 * ## Self-contained on purpose
 *
 * The node shape, the tag normalisation and the state names are written out
 * here instead of imported from mca-actions/todo.ts: a migration records what
 * was done on the day it ran, and must not change meaning when that module
 * evolves.
 */

export const MIGRATION_NAME = '20261126_001_unified_task_tree'

/** The two apps the unified tree retires (UTT-REQ-12, UTT-REQ-21). */
export const REMOVED_MCA_IDS = ['mca.teros.board-manager', 'mca.teros.board-runner'] as const

const TODO_MCA_ID = 'mca.teros.todo-list'

/**
 * The state a column's slug becomes (UTT-REQ-18). Any other slug becomes
 * `pending` and the column's name becomes a tag of the task.
 */
export const COLUMN_STATES: Record<string, string> = {
  backlog: 'planning',
  todo: 'pending',
  in_progress: 'working',
  blocked: 'blocked',
  review: 'review',
  done: 'done',
}

/**
 * The tree events a board subscription event corresponds to (UTT-REQ-24):
 * the inverse of the names the tree's events are recorded under
 * (services/todo-event-recorder.ts, `recordedEventOf`). A board column move
 * is every state change of the tree; reparenting, the planned day and the
 * global play/pause have no board name and are in no list.
 * `board.task_archived` has no tree event of its own — the tree announces an
 * archived task as a plain `task_updated` — so it is left out.
 */
export const BOARD_EVENT_TO_TREE_EVENTS: Record<string, string[]> = {
  'board.task_created': ['task_created'],
  'board.task_moved': ['task_started', 'task_completed', 'task_blocked', 'task_state_changed'],
  'board.task_assigned': ['task_assigned', 'task_unassigned'],
  'board.task_updated': ['task_updated', 'task_output_delivered'],
  'board.task_progress_note': ['task_progress'],
  'board.task_archived': [],
  'board.agent_play_changed': ['agent_play_changed'],
  'board.agent_slots_changed': ['agent_slots_changed'],
  'board.dependency_added': ['dependency_added'],
  'board.dependency_removed': ['dependency_removed'],
}

/** The tree events of a list of board events, each once, in the order of the list. */
function treeEventsOf(boardEvents: unknown[]): string[] {
  const out: string[] = []
  for (const name of boardEvents) {
    for (const event of BOARD_EVENT_TO_TREE_EVENTS[String(name)] ?? []) if (!out.includes(event)) out.push(event)
  }
  return out
}

/** The strings of a filter list; empty when the filter has none. */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v !== '') : []
}

const TOOLS_JSON = join(dirname(fileURLToPath(import.meta.url)), '../../../../mcas/mca.teros.todo-list/tools.json')

// ── Source documents (what the board collections hold) ──────────────────────

interface SourceProject {
  projectId: string
  workspaceId?: string
  name?: string
  description?: string
  context?: string
  boardId?: string
  status?: string
  createdAt?: string
  updatedAt?: string
}

interface SourceColumn {
  columnId: string
  name: string
  slug: string
  position: number
}

interface SourceBoard {
  boardId: string
  projectId: string
  columns?: SourceColumn[]
}

interface SourceArtifact {
  schemaId?: string | null
  schema?: { properties?: Record<string, Record<string, unknown>>; isArray?: boolean }
  data?: unknown
}

interface SourceTask {
  taskId: string
  boardId: string
  columnId?: string
  position?: number
  title?: string
  description?: string
  instructions?: string
  priority?: unknown
  archived?: boolean
  archiveNote?: string
  tags?: unknown
  assignedAgentId?: string
  channelId?: string
  parentTaskId?: string
  dependencies?: unknown
  progressNotes?: Array<{ text?: string; actor?: string; timestamp?: string }>
  activity?: Array<{ eventType?: string; actor?: string; timestamp?: string; details?: Record<string, unknown> }>
  input?: SourceArtifact
  output?: SourceArtifact
  workflowExecutionId?: string
  workflowNodeId?: string
  workflowInputGate?: Record<string, unknown>
  workflowOutputGate?: Record<string, unknown>
  createdAt?: string
  updatedAt?: string
}

type LogActor = { kind: 'user' | 'agent' | 'system'; id?: string }
type LogEntry = { timestamp: number; text: string; actor: LogActor }
type NodeDoc = Document & { nodeId: string; workspaceId: string; kind: 'project' | 'task'; createdAt: number }

// ── Small pure helpers ──────────────────────────────────────────────────────

/** Epoch ms of the first parsable ISO date; 0 when none parses (deterministic, never "now"). */
function ms(...isoDates: Array<string | undefined>): number {
  for (const iso of isoDates) {
    const value = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
    if (!Number.isNaN(value)) return value
  }
  return 0
}

/** Tags as the tree stores them: trimmed, lower-cased, empty ones dropped, each once (UTT-REQ-6). */
function normalizeTags(tags: unknown): string[] {
  const out: string[] = []
  if (!Array.isArray(tags)) return out
  for (const raw of tags) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim().toLowerCase()
    if (tag !== '' && !out.includes(tag)) out.push(tag)
  }
  return out
}

/** Who a board actor string is: an agent, a person, or the system. */
function actorOf(actor: string | undefined, agentIds: Set<string>): LogActor {
  if (typeof actor !== 'string' || actor === '' || actor === 'system' || actor.startsWith('system:')) {
    return { kind: 'system' }
  }
  if (agentIds.has(actor) || actor.startsWith('agent_')) return { kind: 'agent', id: actor }
  return { kind: 'user', id: actor }
}

/** The log line of one board activity entry. */
function activityText(entry: NonNullable<SourceTask['activity']>[number], agentNames: Map<string, string>): string {
  const d = entry.details ?? {}
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  switch (entry.eventType) {
    case 'created':
      return 'Created'
    case 'moved':
      return `Moved: ${str(d.fromColumn) || '?'} → ${str(d.toColumn) || '?'}`
    case 'assigned':
      return `Assigned to ${agentNames.get(str(d.agentId)) || str(d.agentId) || 'an agent'}`
    case 'unassigned':
      return 'Unassigned'
    case 'started':
      return 'Started'
    case 'linked':
      return 'Linked conversation'
    case 'priority_changed':
      return `Priority: ${str(d.oldPriority) || '?'} → ${str(d.newPriority) || '?'}`
    case 'updated':
      return str(d.field) ? `Updated ${str(d.field)}` : 'Updated'
    case 'deleted':
      return 'Deleted'
    case 'status_changed':
      return `${str(d.fromStatus) || '?'} → ${str(d.toStatus) || '?'}`
    case 'running_changed':
      return d.running === true ? 'Agent turn started' : 'Agent turn ended'
    case 'dependency_added':
      return 'Dependency added'
    case 'dependency_removed':
      return 'Dependency removed'
    case 'circular_dependency_detected':
      return 'Circular dependency detected'
    default:
      return str(entry.eventType) || 'Activity'
  }
}

/**
 * The form fields of an artifact schema, when every property is a valid form
 * field (the artifact schema is form-first: same field types); null otherwise.
 */
function formFieldsOf(artifact: SourceArtifact | undefined): Array<Record<string, unknown>> | null {
  const properties = artifact?.schema?.properties
  if (!properties || typeof properties !== 'object') return null
  const fields: Array<Record<string, unknown>> = []
  for (const [key, prop] of Object.entries(properties)) {
    if (!prop || typeof prop !== 'object') return null
    const candidate: Record<string, unknown> = { id: key, type: prop.type, label: prop.label || prop.name || key }
    for (const k of ['description', 'required', 'placeholder', 'options', 'min', 'max']) {
      if (prop[k] !== undefined) candidate[k] = prop[k]
    }
    const parsed = FormFieldSchema.safeParse(candidate)
    if (!parsed.success) return null
    fields.push(parsed.data as Record<string, unknown>)
  }
  return fields.length > 0 ? fields : null
}

/**
 * A board artifact's value as a node input/output: text is markdown; an
 * object that fits its schema's form fields is a form; anything else is kept
 * whole as a JSON block in markdown. Null when the artifact carries no value.
 */
function nodeIoOf(artifact: SourceArtifact | undefined): Document | null {
  if (!artifact || artifact.data === undefined || artifact.data === null) return null
  const data = artifact.data
  if (typeof data === 'string') return { format: 'markdown', markdown: data }
  const fields = formFieldsOf(artifact)
  if (fields && typeof data === 'object' && !Array.isArray(data)) {
    const ids = new Set(fields.map((f) => f.id as string))
    const values = FormValuesSchema.safeParse(data)
    if (values.success && Object.keys(data as object).every((k) => ids.has(k))) {
      return { format: 'form', fields, values: values.data }
    }
  }
  return { format: 'markdown', markdown: `\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`` }
}

/** Rewrite, in place, every `board` window that names a board by id; true when something changed. */
function rewriteBoardWindows(value: unknown, projectOfBoard: Map<string, string>): boolean {
  if (Array.isArray(value)) {
    let changed = false
    for (const item of value) changed = rewriteBoardWindows(item, projectOfBoard) || changed
    return changed
  }
  if (!value || typeof value !== 'object') return false
  const obj = value as Record<string, unknown>
  let changed = false
  const props = obj.props
  if (obj.type === 'board' && props && typeof props === 'object' && !Array.isArray(props)) {
    const p = props as Record<string, unknown>
    const projectId = typeof p.boardId === 'string' ? projectOfBoard.get(p.boardId) : undefined
    if (projectId !== undefined) {
      p.projectId = projectId
      delete p.boardId
      changed = true
    }
  }
  for (const child of Object.values(obj)) changed = rewriteBoardWindows(child, projectOfBoard) || changed
  return changed
}

// ── The migration ───────────────────────────────────────────────────────────

/** What one run did (returned by `migrateBoardsIntoTree`, logged by `up`). */
export interface UnifiedTaskTreeResult {
  workspaces: number
  projects: number
  tasks: number
  projectNodesCreated: number
  taskNodesCreated: number
  /** Tasks whose board or project no longer exists: they belong to no workspace and are not migrated. */
  orphanTasks: number
  runnersCreated: number
  appsRemoved: number
  grantsRemoved: number
  todoAppsCreated: number
  todoGrantsCreated: number
  layoutsRewritten: number
  /** Tree subscriptions written from board subscriptions (UTT-REQ-24). */
  subscriptionsCreated: number
  /** Board subscriptions left with no tree event: not created (UTT-REQ-24). */
  subscriptionsWithoutEvents: number
  /** Board subscriptions whose conversation already has another tree subscription in the workspace: not created. */
  subscriptionsConflicting: number
  /** Board subscriptions of a board whose project no longer exists or has no workspace: not created. */
  subscriptionsOrphan: number
}

/**
 * The whole migration. Exported for its tests; `up` calls it.
 * `now` is the time written on what the migration itself creates (the
 * priority log entry, runners, apps and grants).
 * @spec UTT-REQ-17
 * @spec UTT-REQ-18
 * @spec UTT-REQ-19
 * @spec UTT-REQ-20
 * @spec UTT-REQ-21
 * @spec UTT-REQ-22
 * @spec UTT-REQ-24
 * @spec UTT-NFR-1
 */
export async function migrateBoardsIntoTree(db: Db, now: Date = new Date()): Promise<UnifiedTaskTreeResult> {
  const nodes = db.collection('todo_nodes')
  const result: UnifiedTaskTreeResult = {
    workspaces: 0, projects: 0, tasks: 0, projectNodesCreated: 0, taskNodesCreated: 0, orphanTasks: 0,
    runnersCreated: 0, appsRemoved: 0, grantsRemoved: 0, todoAppsCreated: 0, todoGrantsCreated: 0, layoutsRewritten: 0,
    subscriptionsCreated: 0, subscriptionsWithoutEvents: 0, subscriptionsConflicting: 0, subscriptionsOrphan: 0,
  }

  // 1. The fields the unified tree reads as required, on the nodes already there.
  await nodes.updateMany({ kind: { $nin: ['group', 'project'] }, tags: { $exists: false } }, { $set: { tags: [] } })
  await nodes.updateMany({ unarchivedAt: { $exists: false } }, { $set: { unarchivedAt: null } })

  // 2. The sources (read only).
  const projects = await db.collection<SourceProject>('projects').find({}, { projection: { _id: 0 } }).toArray()
  const boards = await db.collection<SourceBoard>('boards').find({}, { projection: { _id: 0 } }).toArray()
  const boardByProject = new Map(boards.map((b) => [b.projectId, b]))
  const projectOfBoard = new Map(boards.map((b) => [b.boardId, b.projectId]))
  const projectById = new Map(projects.map((p) => [p.projectId, p]))

  const tasksByBoard = new Map<string, SourceTask[]>()
  for await (const task of db.collection<SourceTask>('tasks').find({}, { projection: { _id: 0 } })) {
    const project = projectById.get(projectOfBoard.get(task.boardId) ?? '')
    // The board of a project is the one that names the project (a board
    // without `workspaceId` takes its project's workspace — UTT-NFR-1).
    if (!project || typeof project.workspaceId !== 'string' || project.workspaceId === '') {
      result.orphanTasks += 1
      continue
    }
    const list = tasksByBoard.get(task.boardId) ?? []
    list.push(task)
    tasksByBoard.set(task.boardId, list)
  }

  const agents = await db.collection('agents').find({}, { projection: { _id: 0, agentId: 1, name: 1, fullName: 1 } }).toArray()
  const agentIds = new Set(agents.map((a) => a.agentId as string))
  const agentNames = new Map(agents.map((a) => [a.agentId as string, (a.name as string) || (a.fullName as string) || '']))

  // When each task entered a done column, from the board's event history
  // (the embedded activity is capped, so it may no longer hold the move).
  const doneEventAt = new Map<string, number>()
  const moveEvents = db.collection('board_events').find(
    { eventType: { $in: ['task.moved', 'board.task_moved', 'task.completed'] }, taskId: { $type: 'string' } },
    { projection: { _id: 0, taskId: 1, eventType: 1, timestamp: 1, 'details.toColumn': 1, 'details.toColumnName': 1 } },
  )
  for await (const ev of moveEvents) {
    const to = String(ev.details?.toColumn ?? ev.details?.toColumnName ?? '').toLowerCase()
    if (ev.eventType !== 'task.completed' && to !== 'done') continue
    const at = ms(ev.timestamp as string)
    if (at > (doneEventAt.get(ev.taskId as string) ?? 0)) doneEventAt.set(ev.taskId as string, at)
  }

  // 3. Per workspace: build, insert, verify.
  const byWorkspace = new Map<string, SourceProject[]>()
  for (const project of projects) {
    if (typeof project.workspaceId !== 'string' || project.workspaceId === '') {
      console.warn(`[Migration 20261126_001] project ${project.projectId} has no workspaceId — it belongs to no workspace and is not migrated`)
      continue
    }
    const list = byWorkspace.get(project.workspaceId) ?? []
    list.push(project)
    byWorkspace.set(project.workspaceId, list)
  }

  const failures: string[] = []
  for (const [workspaceId, wsProjects] of byWorkspace) {
    wsProjects.sort((a, b) => ms(a.createdAt) - ms(b.createdAt) || (a.projectId < b.projectId ? -1 : 1))
    const wsProjectIds = wsProjects.map((p) => p.projectId)
    const wsTasks = wsProjects.flatMap((p) => tasksByBoard.get(boardByProject.get(p.projectId)?.boardId ?? '') ?? [])
    const wsTaskIds = new Set(wsTasks.map((t) => t.taskId))

    // "After the nodes already there": the root nodes that are not project nodes of this migration.
    const rootsAlreadyThere = await nodes.countDocuments({ workspaceId, parentId: null, nodeId: { $nin: wsProjectIds } })

    const docs: NodeDoc[] = []
    wsProjects.forEach((project, index) => {
      const createdAt = ms(project.createdAt, project.updatedAt)
      const updatedAt = ms(project.updatedAt, project.createdAt)
      docs.push({
        nodeId: project.projectId,
        parentId: null,
        workspaceId,
        text: project.name ?? '',
        description: project.description ?? '',
        instructions: '',
        context: project.context ?? '',
        completed: false,
        collapsed: false,
        position: rootsAlreadyThere + index,
        log: [],
        createdAt,
        updatedAt,
        kind: 'project',
        input: null,
        unarchivedAt: null,
        ...(project.status === 'archived' ? { archived: true, archivedAt: updatedAt } : {}),
      })

      const board = boardByProject.get(project.projectId)
      const boardTasks = board ? (tasksByBoard.get(board.boardId) ?? []) : []
      const columns = [...(board?.columns ?? [])].sort((a, b) => a.position - b.position)
      const columnIndex = new Map(columns.map((c, i) => [c.columnId, i]))
      const columnById = new Map(columns.map((c) => [c.columnId, c]))
      const doneNames = new Set(columns.filter((c) => c.slug === 'done').map((c) => c.name.toLowerCase()).concat('done'))
      const taskById = new Map(boardTasks.map((t) => [t.taskId, t]))

      // A task with a parent task of the same board is its child; a missing
      // parent, a parent on another board or a parent cycle leaves it under the project.
      const parentOf = (task: SourceTask): string => {
        const parentId = task.parentTaskId
        if (typeof parentId !== 'string' || parentId === task.taskId || !taskById.has(parentId)) return project.projectId
        const seen = new Set<string>([task.taskId])
        let cur: string | undefined = parentId
        while (cur !== undefined && taskById.has(cur)) {
          if (seen.has(cur)) return project.projectId
          seen.add(cur)
          cur = taskById.get(cur)?.parentTaskId
        }
        return parentId
      }

      // Siblings are ordered by column and then by position.
      const siblings = new Map<string, SourceTask[]>()
      for (const task of boardTasks) {
        const parentId = parentOf(task)
        const list = siblings.get(parentId) ?? []
        list.push(task)
        siblings.set(parentId, list)
      }
      const order = (t: SourceTask): number => columnIndex.get(t.columnId ?? '') ?? columns.length
      for (const [parentId, list] of siblings) {
        list.sort((a, b) => order(a) - order(b) || (a.position ?? 0) - (b.position ?? 0) || (a.taskId < b.taskId ? -1 : 1))
        list.forEach((task, position) => {
          const column = columnById.get(task.columnId ?? '')
          const mapped = column ? COLUMN_STATES[column.slug] : undefined
          const state = mapped ?? 'pending'
          const tags = normalizeTags(task.tags)
          // A column with any other slug: pending, and the column's name is a tag (UTT-REQ-18).
          if (column && mapped === undefined) {
            for (const tag of normalizeTags([column.name])) if (!tags.includes(tag)) tags.push(tag)
          }
          const createdAt = ms(task.createdAt, task.updatedAt)
          const updatedAt = ms(task.updatedAt, task.createdAt)

          // Progress notes and activity become log entries with their time and actor (UTT-REQ-19).
          const log: LogEntry[] = []
          for (const note of task.progressNotes ?? []) {
            log.push({ timestamp: ms(note.timestamp, task.updatedAt), text: note.text ?? '', actor: actorOf(note.actor, agentIds) })
          }
          let enteredDoneAt = doneEventAt.get(task.taskId) ?? 0
          let assignedAt = 0
          for (const entry of task.activity ?? []) {
            const at = ms(entry.timestamp, task.updatedAt)
            if (entry.eventType === 'moved' && doneNames.has(String(entry.details?.toColumn ?? '').toLowerCase())) {
              enteredDoneAt = Math.max(enteredDoneAt, at)
            }
            if (entry.eventType === 'assigned') assignedAt = Math.max(assignedAt, at)
            // A progress note is already in the log through `progressNotes`.
            if (entry.eventType === 'progress_note') continue
            log.push({ timestamp: at, text: activityText(entry, agentNames), actor: actorOf(entry.actor, agentIds) })
          }
          log.sort((a, b) => a.timestamp - b.timestamp)
          // The archive note of an archived task is kept as one log entry (UTT-REQ-19).
          if (task.archived === true && typeof task.archiveNote === 'string' && task.archiveNote !== '') {
            log.push({ timestamp: now.getTime(), text: `Archive note: ${task.archiveNote}`, actor: { kind: 'system' } })
          }
          // The priority is kept as one log entry and nowhere else (UTT-REQ-19).
          log.push({ timestamp: now.getTime(), text: `Priority at migration: ${String(task.priority ?? 'none')}`, actor: { kind: 'system' } })

          const output = nodeIoOf(task.output)
          // A list output (`isArray`) stays a list: it is not turned into one
          // form, which set-output could never satisfy against the list gate.
          // Like a task a workflow creates in the tree (tree-task-port
          // expectedOutputOfArtifact), it declares no expected output and its
          // list is delivered as a JSON block (UTT-REQ-19).
          const expectedFields = task.output?.schema?.isArray === true ? null : formFieldsOf(task.output)
          const dependencies = Array.isArray(task.dependencies)
            ? [...new Set(task.dependencies.filter((id): id is string => typeof id === 'string' && id !== task.taskId && wsTaskIds.has(id)))]
            : []
          docs.push({
            nodeId: task.taskId,
            parentId,
            workspaceId,
            text: task.title ?? '',
            description: task.description ?? '',
            instructions: task.instructions ?? '',
            completed: state === 'done',
            collapsed: false,
            position,
            log,
            createdAt,
            updatedAt,
            kind: 'task',
            state,
            blockedReason: null,
            progress: state === 'done' || state === 'review' ? 100 : null,
            input: nodeIoOf(task.input),
            output,
            tags,
            dependencies,
            // `running`, stop requests and review claims are not carried: a migrated task is not running.
            running: false,
            unarchivedAt: null,
            ...(typeof task.assignedAgentId === 'string' && task.assignedAgentId !== ''
              ? { assignee: { kind: 'agent', id: task.assignedAgentId }, assignedAt: assignedAt || createdAt }
              : {}),
            ...(typeof task.channelId === 'string' && task.channelId !== '' ? { channelId: task.channelId } : {}),
            ...(output ? { outputUpdatedAt: updatedAt } : {}),
            // An output artifact with a form schema is the output the task must deliver.
            ...(expectedFields && expectedFields.length <= 40 ? { expectedOutput: { format: 'form', fields: expectedFields } } : {}),
            // Completion: when it entered its done column, or its last update (UTT-REQ-23).
            ...(state === 'done' ? { completedAt: enteredDoneAt || updatedAt } : {}),
            ...(task.archived === true ? { archived: true, archivedAt: updatedAt } : {}),
            ...(task.workflowExecutionId !== undefined ? { workflowExecutionId: task.workflowExecutionId } : {}),
            ...(task.workflowNodeId !== undefined ? { workflowNodeId: task.workflowNodeId } : {}),
            ...(task.workflowInputGate !== undefined ? { workflowInputGate: task.workflowInputGate } : {}),
            ...(task.workflowOutputGate !== undefined ? { workflowOutputGate: task.workflowOutputGate } : {}),
          })
        })
      }
    })

    // Insert what is not there yet.
    const ids = docs.map((d) => d.nodeId)
    const present = new Set(
      (await nodes.find({ workspaceId, nodeId: { $in: ids } }, { projection: { _id: 0, nodeId: 1 } }).toArray()).map((n) => n.nodeId as string),
    )
    const missing = docs.filter((d) => !present.has(d.nodeId))
    if (missing.length > 0) {
      try {
        await nodes.insertMany(missing, { ordered: false })
      } catch (err) {
        // A node that could not be written is found by the verification below.
        console.error(`[Migration 20261126_001] workspace ${workspaceId}: writing nodes failed:`, err instanceof Error ? err.message : err)
      }
    }

    // Verify: a source has its node when the workspace holds one with its id,
    // kind and creation time.
    const written = new Map(
      (await nodes.find({ workspaceId, nodeId: { $in: ids } }, { projection: { _id: 0, nodeId: 1, kind: 1, createdAt: 1 } }).toArray()).map(
        (n) => [n.nodeId as string, n] as const,
      ),
    )
    const own = (d: NodeDoc): boolean => {
      const n = written.get(d.nodeId)
      return n !== undefined && n.kind === d.kind && n.createdAt === d.createdAt
    }
    const projectNodes = docs.filter((d) => d.kind === 'project' && own(d)).length
    const taskNodes = docs.filter((d) => d.kind === 'task' && own(d)).length
    result.workspaces += 1
    result.projects += wsProjects.length
    result.tasks += wsTasks.length
    result.projectNodesCreated += missing.filter((d) => d.kind === 'project' && own(d)).length
    result.taskNodesCreated += missing.filter((d) => d.kind === 'task' && own(d)).length
    if (projectNodes !== wsProjects.length || taskNodes !== wsTasks.length) {
      const line =
        `workspace ${workspaceId}: ${projectNodes} project node(s) for ${wsProjects.length} project(s), ` +
        `${taskNodes} task node(s) for ${wsTasks.length} board task(s)`
      console.error(`[Migration 20261126_001] ✗ ${line}`)
      failures.push(line)
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `[Migration 20261126_001] the tree does not hold every project and board task — the backend must not start. ${failures.join('; ')}`,
    )
  }

  // 4. Agents that played on boards keep working (UTT-REQ-20): one Tasks
  // runner per (workspace, agent) with play on in at least one project —
  // play on, the whole tree, the largest number of slots it had on a project,
  // and `pickUnplanned` on (TODOAP-REQ-33): migrated tasks have no planned day
  // and the board autoplay took them without one.
  // An agent that already has a runner keeps it unchanged; it receives
  // `pickUnplanned: false` from 20261126_003_runner_pick_unplanned, which runs
  // after this migration.
  const played = new Map<string, { workspaceId: string; agentId: string; slots: number; play: boolean }>()
  for await (const rel of db.collection('agent_project_relationships').find({}, { projection: { _id: 0 } })) {
    const workspaceId = projectById.get(rel.projectId as string)?.workspaceId
    if (typeof workspaceId !== 'string' || workspaceId === '' || typeof rel.agentId !== 'string') continue
    const key = `${workspaceId}\u0000${rel.agentId}`
    const entry = played.get(key) ?? { workspaceId, agentId: rel.agentId, slots: 0, play: false }
    entry.slots = Math.max(entry.slots, typeof rel.slots === 'number' ? rel.slots : 0)
    entry.play = entry.play || rel.playEnabled === true
    played.set(key, entry)
  }
  const runners = db.collection('todo_autoplay_runners')
  for (const entry of played.values()) {
    if (!entry.play) continue
    if (entry.slots < 1) {
      // A Tasks runner cannot play with no slot (TODOAP): nothing to leave.
      console.warn(`[Migration 20261126_001] agent ${entry.agentId} had play on with 0 slots in workspace ${entry.workspaceId} — no runner created`)
      continue
    }
    const res = await runners.updateOne(
      { workspaceId: entry.workspaceId, agentId: entry.agentId },
      { $setOnInsert: { slots: entry.slots, playEnabled: true, scopeNodeId: null, pickUnassigned: false, pickUnplanned: true, createdAt: now, updatedAt: now } },
      { upsert: true },
    )
    if (res.upsertedCount > 0) result.runnersCreated += 1
  }

  // 5. Installs and grants of the two removed apps (UTT-REQ-21).
  const apps = db.collection('apps')
  const access = db.collection('agent_app_access')
  const removedApps = await apps.find({ mcaId: { $in: [...REMOVED_MCA_IDS] } }, { projection: { _id: 0, appId: 1, ownerId: 1 } }).toArray()
  if (removedApps.length > 0) {
    const workspaceOfApp = new Map(removedApps.map((a) => [a.appId as string, a.ownerId as string]))
    const removedAppIds = [...workspaceOfApp.keys()]
    const grants = await access.find({ appId: { $in: removedAppIds } }, { projection: { _id: 0, agentId: 1, appId: 1 } }).toArray()
    const todoAppOf = new Map<string, string | null>()
    let installPermissions: ReturnType<typeof createInstallPermissions> | null = null
    for (const grant of grants) {
      const workspaceId = workspaceOfApp.get(grant.appId as string)
      if (typeof workspaceId !== 'string' || workspaceId === '') continue
      if (!todoAppOf.has(workspaceId)) {
        const existing = await apps.find({ mcaId: TODO_MCA_ID, ownerId: workspaceId }, { projection: { _id: 0, appId: 1, scope: 1 } }).toArray()
        let appId: string | null = (existing.find((a) => a.scope === 'shared') ?? existing[0])?.appId ?? null
        if (appId === null) {
          const workspace = await db.collection('workspaces').findOne({ workspaceId }, { projection: { _id: 0, ownerId: 1 } })
          if (typeof workspace?.ownerId === 'string' && workspace.ownerId !== '') {
            installPermissions ??= createInstallPermissions((JSON.parse(readFileSync(TOOLS_JSON, 'utf8')) as { tools: Array<{ name: string }> }).tools)
            let name = 'todo-list'
            for (let n = 2; (await apps.countDocuments({ ownerId: workspaceId, scope: 'shared', name })) > 0; n++) name = `todo-list-${n}`
            appId = generateAppId()
            await apps.insertOne({
              appId,
              mcaId: TODO_MCA_ID,
              ownerId: workspaceId,
              ownerType: 'workspace',
              installedBy: workspace.ownerId,
              scope: 'shared',
              name,
              status: 'active',
              permissions: installPermissions,
              createdAt: now.toISOString(),
              updatedAt: now.toISOString(),
            })
            result.todoAppsCreated += 1
          } else {
            console.warn(`[Migration 20261126_001] workspace ${workspaceId} not found — cannot install ${TODO_MCA_ID} for the agents that had a board app there`)
          }
        }
        todoAppOf.set(workspaceId, appId)
      }
      const todoAppId = todoAppOf.get(workspaceId)
      if (!todoAppId) continue
      const res = await access.updateOne(
        { agentId: grant.agentId, appId: todoAppId },
        { $setOnInsert: { grantedBy: 'system', grantedAt: now.toISOString() } },
        { upsert: true },
      )
      if (res.upsertedCount > 0) result.todoGrantsCreated += 1
    }
    result.grantsRemoved = (await access.deleteMany({ appId: { $in: removedAppIds } })).deletedCount
    result.appsRemoved = (await apps.deleteMany({ appId: { $in: removedAppIds } })).deletedCount
  }

  // 6. Saved layouts: a `board` window that names a board by id now names the board's project.
  const desktops = db.collection('user_desktop_state')
  for await (const doc of desktops.find({}, { projection: { state: 1 } })) {
    const state = doc.state as Record<string, unknown> | undefined
    if (!state || typeof state !== 'object') continue
    const $set: Record<string, string> = {}
    for (const [key, raw] of Object.entries(state)) {
      if (typeof raw !== 'string' || !raw.includes('boardId') || !raw.includes('board')) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        continue
      }
      if (rewriteBoardWindows(parsed, projectOfBoard)) $set[`state.${key}`] = JSON.stringify(parsed)
    }
    if (Object.keys($set).length > 0) {
      await desktops.updateOne({ _id: doc._id }, { $set })
      result.layoutsRewritten += 1
    }
  }

  // 7. Daily statistics are keyed by workspace, project and day from now on (UTT-REQ-14).
  const stats = db.collection('board_daily_stats')
  const statsIndexes = await stats.indexes().catch(() => [] as Document[])
  if (statsIndexes.some((i) => i.name === 'boardId_date_unique')) await stats.dropIndex('boardId_date_unique')

  // 8. Board subscriptions become tree subscriptions (UTT-REQ-24): the same
  // subscriber (conversation and agent), limited to the node of the board's
  // project, with the tree events its board events correspond to. A board
  // subscription without an event filter received every board event: it gets
  // the tree events of all of them. The filters the tree has an equivalent
  // for are carried (tasks → nodes, agents → assignees, columns → states);
  // the tree cannot filter by tag.
  const columnsOfBoard = new Map(boards.map((b) => [b.boardId, new Map((b.columns ?? []).map((c) => [c.columnId, c]))]))
  const todoSubscriptions = db.collection('todo_subscriptions')
  const boardSubscriptions = await db
    .collection('board_subscriptions')
    .find({}, { projection: { _id: 0 } })
    .sort({ createdAt: 1, subscriptionId: 1 })
    .toArray()
  for (const sub of boardSubscriptions) {
    const id = sub.subscriptionId as string
    const projectId = projectOfBoard.get(sub.boardId as string)
    const workspaceId = projectById.get(projectId ?? '')?.workspaceId
    if (typeof id !== 'string' || id === '' || typeof sub.channelId !== 'string' || sub.channelId === '') {
      console.warn(`[Migration 20261126_001] board subscription ${String(id)} has no id or no conversation — not migrated`)
      result.subscriptionsOrphan += 1
      continue
    }
    if (projectId === undefined || typeof workspaceId !== 'string' || workspaceId === '') {
      console.warn(`[Migration 20261126_001] board subscription ${id}: board ${String(sub.boardId)} has no project in a workspace — not migrated`)
      result.subscriptionsOrphan += 1
      continue
    }
    const boardFilter = (sub.filter ?? {}) as Record<string, unknown>
    const boardEvents = strings(boardFilter.eventTypes)
    const eventTypes = treeEventsOf(boardEvents.length > 0 ? boardEvents : Object.keys(BOARD_EVENT_TO_TREE_EVENTS))
    if (eventTypes.length === 0) {
      console.warn(`[Migration 20261126_001] board subscription ${id} (${boardEvents.join(', ')}) has no event with an equivalent in the tree — not migrated`)
      result.subscriptionsWithoutEvents += 1
      continue
    }
    // Written by an earlier run of this migration.
    if ((await todoSubscriptions.countDocuments({ subscriptionId: id })) > 0) continue
    // A conversation has one tree subscription per workspace.
    if ((await todoSubscriptions.countDocuments({ workspaceId, channelId: sub.channelId })) > 0) {
      console.warn(
        `[Migration 20261126_001] board subscription ${id}: conversation ${sub.channelId} already has a tree subscription in workspace ${workspaceId} — not migrated`,
      )
      result.subscriptionsConflicting += 1
      continue
    }
    const filter: Record<string, string[]> = { groupNodeIds: [projectId], eventTypes }
    const wakeUpOn = treeEventsOf(strings(boardFilter.wakeUpOn))
    if (wakeUpOn.length > 0) filter.wakeUpOn = wakeUpOn
    else if (strings(boardFilter.wakeUpOn).length > 0) {
      console.warn(`[Migration 20261126_001] board subscription ${id}: none of its wake-up events has an equivalent in the tree — it wakes on every event it receives`)
    }
    const nodeIds = strings(boardFilter.taskIds)
    if (nodeIds.length > 0) filter.nodeIds = nodeIds
    const assigneeIds = strings(boardFilter.agentIds)
    if (assigneeIds.length > 0) filter.assigneeIds = assigneeIds
    const columnIds = strings(boardFilter.columnIds)
    if (columnIds.length > 0) {
      const columns = columnsOfBoard.get(sub.boardId as string)
      const states: string[] = []
      for (const columnId of columnIds) {
        const column = columns?.get(columnId)
        if (!column) continue
        const state = COLUMN_STATES[column.slug] ?? 'pending'
        if (!states.includes(state)) states.push(state)
      }
      if (states.length > 0) filter.states = states
      else console.warn(`[Migration 20261126_001] board subscription ${id}: none of its columns exists on the board — the column filter is not carried`)
    }
    if (strings(boardFilter.tags).length > 0) {
      console.warn(`[Migration 20261126_001] board subscription ${id}: the tree cannot filter by tag — the tag filter (${strings(boardFilter.tags).join(', ')}) is not carried`)
    }
    await todoSubscriptions.insertOne({
      subscriptionId: id,
      workspaceId,
      channelId: sub.channelId,
      agentId: sub.agentId,
      filter,
      createdAt: sub.createdAt instanceof Date ? sub.createdAt : now,
      updatedAt: sub.updatedAt instanceof Date ? sub.updatedAt : now,
    })
    result.subscriptionsCreated += 1
  }

  return result
}

const migration: Migration = {
  description:
    'Unified task tree: every project becomes a project node and every board task a task node of its ' +
    "workspace's tree (ids kept, columns to states), verified per workspace; board autoplay settings become " +
    'Tasks runners; installs and grants of the board apps become access to the todo-list; board windows ' +
    'saved by board id point at the project; board subscriptions become tree subscriptions of the project.',

  async up(db: Db): Promise<void> {
    const startedAt = Date.now()
    const r = await migrateBoardsIntoTree(db)
    console.log(
      `[Migration 20261126_001] ${r.projects} project(s) and ${r.tasks} board task(s) in ${r.workspaces} workspace(s): ` +
        `${r.projectNodesCreated} project node(s) and ${r.taskNodesCreated} task node(s) created` +
        (r.orphanTasks > 0 ? `, ${r.orphanTasks} task(s) without a project left out` : '') +
        `; ${r.runnersCreated} runner(s) created; ${r.appsRemoved} board app install(s) and ${r.grantsRemoved} grant(s) removed, ` +
        `${r.todoAppsCreated} todo-list install(s) and ${r.todoGrantsCreated} grant(s) created; ` +
        `${r.layoutsRewritten} saved layout(s) rewritten; ${r.subscriptionsCreated} board subscription(s) moved to the tree, ` +
        `${r.subscriptionsWithoutEvents} not created for lack of an event with an equivalent in the tree, ` +
        `${r.subscriptionsConflicting} not created because the conversation already had a tree subscription, ` +
        `${r.subscriptionsOrphan} without a project — ${Date.now() - startedAt} ms`,
    )
  },

  // The old collections were never modified: there is nothing to restore.
  async down(_db: Db): Promise<void> {},
}

export default migration
