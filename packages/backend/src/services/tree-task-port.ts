/**
 * Tree task port — what the systems that used to work on board tasks need
 * from the Tasks tree: Automate (the workflow engine's task steps and the
 * `create-task` starter action) and the HTTP task routes.
 *
 * A board task is now a task node of `todo_nodes` under its project node
 * (docs/specs/tasks/20261126_unified-task-tree.md); a board column is a task
 * state. This module holds, in one place:
 *
 *   - the names a column may be given by (the state, or the slug of one of
 *     the six default board columns);
 *   - the conversion between a board artifact (`{ schemaId, schema, data }`,
 *     the shape the workflow gates and Automate speak) and the tree's NodeIO
 *     / expected output — the same conversion the unified-task-tree migration
 *     applied to the board tasks it moved, plus its inverse for the gates;
 *   - the server-side writes on task nodes: create a task under a project,
 *     send a task back to a state, append a log entry.
 *
 * Every read and write is scoped by `workspaceId`.
 *
 * @spec UTTX-REQ-1
 * @spec UTTX-REQ-2
 */

import { generateId } from '@teros/core'
import { type FormField, FormFieldSchema, FormValuesSchema } from '@teros/shared'
import type { Collection, Db } from 'mongodb'
import { getMcaActionDeps } from '../mca-actions'
import {
  type ExpectedOutput,
  type NodeIO,
  type NodeState,
  NODE_STATES,
  normalizeTags,
  allowedTransitionsOf,
  TASK_KINDS_FILTER,
  TODO_NODES_COLLECTION,
  type TodoNode,
  writeNode,
  writeStateTransition,
} from '../mca-actions/todo'
import { type LogActor, logEntry, SYSTEM_ACTOR } from '../mca-actions/todo-log'
import {
  actorFromLogActor,
  emitTaskAssigned,
  emitTaskBlocked,
  emitTaskCreated,
  emitTaskProgress,
  emitTaskStarted,
} from './todo-event-emitters'

// ============================================================================
// Columns are states
// ============================================================================

/**
 * The state each of the six default board columns names, by slug
 * (UTT-REQ-18): where an API or a stored configuration names a column, the
 * slug is accepted as the name of its state.
 * @spec UTTX-REQ-1
 */
export const COLUMN_SLUG_STATES: Readonly<Record<string, NodeState>> = {
  backlog: 'planning',
  todo: 'pending',
  in_progress: 'working',
  blocked: 'blocked',
  review: 'review',
  done: 'done',
}

/**
 * The state a column name stands for: the name of a state, or the slug of
 * one of the six default columns. Null for anything else.
 * @spec UTTX-REQ-1
 */
export function stateOfColumn(name: string): NodeState | null {
  if ((NODE_STATES as readonly string[]).includes(name)) return name as NodeState
  return Object.hasOwn(COLUMN_SLUG_STATES, name) ? COLUMN_SLUG_STATES[name] : null
}

/**
 * The states a task may be created in: a task cannot be created blocked (it
 * needs a reason) nor cancelled.
 * @spec UTTX-REQ-2
 */
export const CREATE_TASK_STATES: readonly NodeState[] = ['planning', 'pending', 'working', 'review', 'done']

// ============================================================================
// Artifacts <-> NodeIO
// ============================================================================

/** A board artifact: a typed value attached to a task (its input or its deliverable). */
export interface TaskArtifactLike {
  schemaId?: string | null
  schema?: { properties?: Record<string, unknown>; isArray?: boolean } | Record<string, unknown>
  data?: unknown
}

/** Max number of fields an expected `form` output may define (todo.ts ExpectedOutputSchema). */
const MAX_EXPECTED_FIELDS = 40

/**
 * The form fields of an artifact schema, when every property is a valid form
 * field (the artifact schema is form-first: same field types); null otherwise.
 * @spec UTTX-REQ-2
 */
export function formFieldsOfArtifact(artifact: TaskArtifactLike | undefined): FormField[] | null {
  const properties = (artifact?.schema as { properties?: unknown } | undefined)?.properties
  if (!properties || typeof properties !== 'object') return null
  const fields: FormField[] = []
  for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') return null
    const prop = raw as Record<string, unknown>
    const candidate: Record<string, unknown> = { id: key, type: prop.type, label: prop.label || prop.name || key }
    for (const k of ['description', 'required', 'placeholder', 'options', 'min', 'max']) {
      if (prop[k] !== undefined) candidate[k] = prop[k]
    }
    const parsed = FormFieldSchema.safeParse(candidate)
    if (!parsed.success) return null
    fields.push(parsed.data)
  }
  return fields.length > 0 ? fields : null
}

/**
 * An artifact's value as a node input/output: text is markdown; an object
 * that fits its schema's form fields is a form; anything else is kept whole
 * as a JSON block in markdown. Null when the artifact carries no value.
 * @spec UTTX-REQ-2
 */
export function nodeIoOfArtifact(artifact: TaskArtifactLike | undefined): NodeIO | null {
  if (!artifact || artifact.data === undefined || artifact.data === null) return null
  const data = artifact.data
  if (typeof data === 'string') return { format: 'markdown', markdown: data }
  const fields = formFieldsOfArtifact(artifact)
  if (fields && typeof data === 'object' && !Array.isArray(data)) {
    const ids = new Set(fields.map((f) => f.id))
    const values = FormValuesSchema.safeParse(data)
    if (values.success && Object.keys(data as object).every((k) => ids.has(k))) {
      return { format: 'form', fields, values: values.data }
    }
  }
  return { format: 'markdown', markdown: `\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`` }
}

/**
 * The output a task must deliver, from the artifact of its output: a form
 * with the schema's fields when the schema is one object that fits a form;
 * null otherwise (no declared output — a list of objects, or a schema a form
 * cannot hold, is delivered as a JSON block in markdown).
 * @spec UTTX-REQ-2
 */
export function expectedOutputOfArtifact(artifact: TaskArtifactLike | undefined): ExpectedOutput | null {
  if ((artifact?.schema as { isArray?: unknown } | undefined)?.isArray === true) return null
  const fields = formFieldsOfArtifact(artifact)
  if (!fields || fields.length > MAX_EXPECTED_FIELDS) return null
  return { format: 'form', fields }
}

const JSON_BLOCK = /^```json\n([\s\S]*)\n```$/

/**
 * The value a task's output carries for a workflow gate — the inverse of
 * nodeIoOfArtifact: a form is its values, markdown is its text, and markdown
 * that is exactly one JSON block is the value inside it when the gate is
 * typed by an artifact other than free text (`typed`). A file is its
 * descriptor. Undefined when the task has no output.
 * @spec UTTX-REQ-2
 */
export function artifactDataOfNodeIo(io: NodeIO | null | undefined, typed: boolean): unknown {
  if (!io) return undefined
  if (io.format === 'form') return io.values
  if (io.format === 'file') return { objectId: io.objectId, url: io.url, name: io.name, mime: io.mime, size: io.size }
  if (typed) {
    const block = JSON_BLOCK.exec(io.markdown.trim())
    if (block) {
      try {
        return JSON.parse(block[1])
      } catch {
        // Not JSON after all: it is the text.
      }
    }
  }
  return io.markdown
}

/**
 * The value of a workflow task's output for its output gate.
 * @spec UTTX-REQ-2
 */
export function gateDataOfTask(node: Pick<TodoNode, 'output' | 'workflowOutputGate'>): unknown {
  const schemaId = node.workflowOutputGate?.schemaId
  const typed = typeof schemaId === 'string' && schemaId !== '' && schemaId !== 'markdown'
  return artifactDataOfNodeIo(node.output, typed)
}

// ============================================================================
// Reads
// ============================================================================

function taskNodes(db: Db): Collection<TodoNode> {
  return db.collection<TodoNode>(TODO_NODES_COLLECTION)
}

/** The project node `projectId` of the workspace; null when there is none. Scope: { workspaceId, nodeId }. */
export async function findProjectNode(db: Db, workspaceId: string, projectId: string): Promise<TodoNode | null> {
  return taskNodes(db).findOne({ workspaceId, nodeId: projectId, kind: 'project' }, { projection: { _id: 0 } })
}

/** The task node `nodeId` of the workspace; null when there is none (or it is a group or a project). Scope: { workspaceId, nodeId }. */
export async function findTaskNode(db: Db, workspaceId: string, nodeId: string): Promise<TodoNode | null> {
  return taskNodes(db).findOne({ workspaceId, nodeId, kind: TASK_KINDS_FILTER }, { projection: { _id: 0 } })
}

/**
 * The task node `nodeId` in one of the given workspaces (the workspaces a
 * user belongs to); null when none of them has it.
 * Scope: { workspaceId: { $in }, nodeId }.
 * @spec UTTX-REQ-1
 */
export async function findTaskNodeIn(db: Db, workspaceIds: string[], nodeId: string): Promise<TodoNode | null> {
  if (workspaceIds.length === 0) return null
  return taskNodes(db).findOne(
    { workspaceId: { $in: workspaceIds }, nodeId, kind: TASK_KINDS_FILTER },
    { projection: { _id: 0 } },
  )
}

/**
 * The names of the project nodes `projectIds` of the workspace, by id.
 * Scope: { workspaceId, nodeId: { $in } }.
 * @spec UTTX-REQ-2
 */
export async function projectNamesOf(db: Db, workspaceId: string, projectIds: string[]): Promise<Map<string, string>> {
  const projects = await taskNodes(db)
    .find({ workspaceId, nodeId: { $in: projectIds }, kind: 'project' }, { projection: { _id: 0, nodeId: 1, text: 1 } })
    .toArray()
  return new Map(projects.map((p) => [p.nodeId, p.text]))
}

// ============================================================================
// Writes
// ============================================================================

/** Broadcast a server-side node write to the workspace's Tasks windows (`todo_node_changed`). */
function broadcast(workspaceId: string, node: TodoNode, action: string): void {
  void getMcaActionDeps()
    .todoAutoplay?.broadcastNodeChanged(workspaceId, node, action)
    .catch((err: unknown) => console.error('[tree-task-port] broadcast failed:', err))
}

/** A task to create under a project node. */
export interface NewProjectTask {
  workspaceId: string
  /** The project node the task is created under. */
  projectId: string
  title: string
  description: string
  instructions: string
  /** Where it lands: a state or a default column slug (stateOfColumn). */
  column: string
  tags: string[]
  /** The agent the task is assigned to. */
  assignedAgentId?: string
  /** The task's input artifact. */
  input?: TaskArtifactLike
  /** The artifact the task must deliver (its type and schema). */
  output?: TaskArtifactLike
  workflowExecutionId?: string
  workflowNodeId?: string
  workflowInputGate?: Record<string, unknown>
  workflowOutputGate?: Record<string, unknown>
  /** First log entry of the task: who or what created it. */
  createdLog: string
}

/**
 * Create a task node under a project node of the workspace, at the end of
 * the project's children. Emits the same to-do events a task created by hand
 * emits (task_created, task_assigned) and broadcasts the write. Creation does
 * not run autoplay: the scheduler picks the task up when it is eligible.
 * Throws when the project is not a project node of the workspace or the
 * column names no state a task can be created in.
 * Scope: { workspaceId, nodeId } read, { workspaceId, parentId } count, insert with workspaceId.
 * @spec UTTX-REQ-2
 */
export async function createProjectTask(db: Db, task: NewProjectTask): Promise<TodoNode> {
  const state = stateOfColumn(task.column)
  if (state === null || !CREATE_TASK_STATES.includes(state)) {
    throw new Error(
      `"${task.column}" is not a state a task can be created in. Use one of: ${CREATE_TASK_STATES.join(', ')} ` +
        '(or a default column slug: backlog, todo, in_progress, review, done).',
    )
  }
  const project = await findProjectNode(db, task.workspaceId, task.projectId)
  if (!project) throw new Error(`Project ${task.projectId} not found in workspace ${task.workspaceId}`)

  const nodes = taskNodes(db)
  const position = await nodes.countDocuments({ workspaceId: task.workspaceId, parentId: project.nodeId })
  const now = Date.now()
  const input = nodeIoOfArtifact(task.input)
  const expectedOutput = expectedOutputOfArtifact(task.output)
  const assignee = task.assignedAgentId ? ({ kind: 'agent', id: task.assignedAgentId } as const) : null
  const node: TodoNode = {
    nodeId: generateId('tn'),
    parentId: project.nodeId,
    workspaceId: task.workspaceId,
    text: task.title,
    description: task.description,
    instructions: task.instructions,
    completed: state === 'done',
    collapsed: false,
    position,
    log: [logEntry({ text: task.createdLog, actor: SYSTEM_ACTOR }, now)],
    createdAt: now,
    updatedAt: now,
    kind: 'task',
    state,
    blockedReason: null,
    progress: state === 'done' || state === 'review' ? 100 : null,
    input,
    output: null,
    tags: normalizeTags(task.tags),
    dependencies: [],
    running: false,
    unarchivedAt: null,
    // APO-REQ-6: written on every node (no review conversation yet).
    reviewChannelId: null,
    reviewPending: false,
    // APO-REQ-8: written on every node (not blocked).
    blockedFrom: null,
    ...(assignee ? { assignee, assignedAt: now } : {}),
    ...(expectedOutput ? { expectedOutput } : {}),
    ...(state === 'done' ? { completedAt: now } : {}),
    ...(task.workflowExecutionId !== undefined ? { workflowExecutionId: task.workflowExecutionId } : {}),
    ...(task.workflowNodeId !== undefined ? { workflowNodeId: task.workflowNodeId } : {}),
    ...(task.workflowInputGate !== undefined ? { workflowInputGate: task.workflowInputGate } : {}),
    ...(task.workflowOutputGate !== undefined ? { workflowOutputGate: task.workflowOutputGate } : {}),
  }
  await nodes.insertOne({ ...node })

  const subscriptions = getMcaActionDeps().todoSubscriptions
  if (subscriptions) {
    try {
      emitTaskCreated(subscriptions, task.workspaceId, node, project.text, {})
      if (assignee) emitTaskAssigned(subscriptions, task.workspaceId, node, {})
    } catch (err) {
      console.error(`[tree-task-port] event emission failed for ${node.nodeId}:`, err)
    }
  }
  broadcast(task.workspaceId, node, 'add-node')
  return node
}

/**
 * Send a task back to `working` or `blocked` (a rejected deliverable): the
 * state transition every transition goes through, written by the system,
 * with the to-do event of the transition and the broadcast. A task already
 * in the state stays as it is. Null when the task does not exist, cannot go
 * from its state to that one (allowedTransitionsOf) or changed meanwhile.
 * Scope: { workspaceId, nodeId }.
 * @spec UTTX-REQ-2
 */
export async function sendTaskBack(
  db: Db,
  workspaceId: string,
  nodeId: string,
  state: 'working' | 'blocked',
  reason: string,
): Promise<TodoNode | null> {
  const node = await findTaskNode(db, workspaceId, nodeId)
  if (!node) return null
  const from = node.state as NodeState
  if (from === state) return node
  if (!allowedTransitionsOf(node).includes(state)) return null
  const updated = await writeStateTransition(db, workspaceId, node, state, {
    reason: state === 'blocked' ? reason : null,
    actor: SYSTEM_ACTOR,
  })
  if (!updated) return null
  const subscriptions = getMcaActionDeps().todoSubscriptions
  if (subscriptions) {
    try {
      if (state === 'working') emitTaskStarted(subscriptions, workspaceId, updated, from, {})
      else emitTaskBlocked(subscriptions, workspaceId, updated, from, reason, {})
    } catch (err) {
      console.error(`[tree-task-port] event emission failed for ${nodeId}:`, err)
    }
  }
  broadcast(workspaceId, updated, 'set-state')
  return updated
}

/**
 * Append a log entry to a task (the tree's progress note), with the to-do
 * event of a progress note and the broadcast. Null when the task does not
 * exist.
 * Scope: { workspaceId, nodeId }.
 * @spec UTTX-REQ-2
 */
export async function addTaskLogEntry(
  db: Db,
  workspaceId: string,
  nodeId: string,
  text: string,
  actor: LogActor,
): Promise<TodoNode | null> {
  const node = await findTaskNode(db, workspaceId, nodeId)
  if (!node) return null
  // The write of the add-log-entry action: a note also resets the re-wake counters.
  const updated = await writeNode(db, workspaceId, nodeId, {
    $set: { autoWakeCount: 0, startFailCount: 0 },
    log: { text, actor },
  })
  if (!updated) return null
  const subscriptions = getMcaActionDeps().todoSubscriptions
  if (subscriptions) {
    try {
      emitTaskProgress(subscriptions, workspaceId, updated, null, text, actorFromLogActor(actor))
    } catch (err) {
      console.error(`[tree-task-port] event emission failed for ${nodeId}:`, err)
    }
  }
  broadcast(workspaceId, updated, 'add-log-entry')
  return updated
}
