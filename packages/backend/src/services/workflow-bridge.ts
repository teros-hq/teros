/**
 * Production Board Bridge & Board Control — adapters that connect the
 * Workflow Engine to the Tasks tree.
 *
 * - `TreeTaskBridge` implements the `BoardBridge` interface (createTask,
 *   getTask): the engine creates a task node under the project node for an
 *   action node and reads its state and output.
 *
 * - `TreeTaskControl` implements the `BoardControl` interface (setTaskState,
 *   addProgressNote): the ActionBridge rejects a task (sends it back when its
 *   output does not pass the output gate) and says why in its log.
 *
 * A task belongs to the workspace of the workflow execution that created it:
 * both adapters read the workspace from the execution (never from the task
 * id alone) and scope every node read and write by it.
 *
 * These are the production counterparts of InMemoryBoardBridge.
 *
 * @spec UTTX-REQ-2
 */

import type { BoardBridge, BoardControl, CreateTaskParams, TaskInfo } from '@teros/workflows/bridge'
import type { WorkflowStore } from '@teros/workflows/engine'
import type { Db } from 'mongodb'
import { SYSTEM_ACTOR } from '../mca-actions/todo-log'
import {
  addTaskLogEntry,
  createProjectTask,
  findTaskNode,
  gateDataOfTask,
  sendTaskBack,
  type TaskArtifactLike,
} from './tree-task-port'

/** Where a workflow task lands when its action node names no target column: the former Backlog. */
const DEFAULT_WORKFLOW_TASK_COLUMN = 'planning'

/** The workspace of the execution that created the task; null when the task belongs to no execution. */
async function workspaceOfTask(store: WorkflowStore, taskId: string): Promise<string | null> {
  const step = await store.getStepByTaskId(taskId)
  if (!step) return null
  const execution = await store.getExecution(step.executionId)
  return execution ? execution.workspaceId : null
}

// ============================================================================
// TREE TASK BRIDGE — Engine → tree (create tasks, read state and output)
// ============================================================================

/** @spec UTTX-REQ-2 */
export class TreeTaskBridge implements BoardBridge {
  constructor(
    private db: Db,
    private store: WorkflowStore,
  ) {}

  async createTask(params: CreateTaskParams): Promise<{ taskId: string }> {
    if (!params.workflowExecutionId) {
      throw new Error('[TreeTaskBridge] A workflow task needs the execution that creates it')
    }
    const execution = await this.store.getExecution(params.workflowExecutionId)
    if (!execution) {
      throw new Error(`[TreeTaskBridge] Execution not found: ${params.workflowExecutionId}`)
    }
    const node = await createProjectTask(this.db, {
      workspaceId: execution.workspaceId,
      projectId: params.projectId,
      title: params.title,
      description: params.description,
      instructions: params.instructions,
      column: params.targetColumn === undefined ? DEFAULT_WORKFLOW_TASK_COLUMN : params.targetColumn,
      tags: params.tags,
      assignedAgentId: params.assignedAgentId,
      // The workflows package types the schema snapshot as ArtifactSchema; the
      // tree converts it to its own input / expected output.
      input: params.input as TaskArtifactLike | undefined,
      output: params.output as TaskArtifactLike | undefined,
      workflowInputGate: params.workflowInputGate as Record<string, unknown> | undefined,
      workflowOutputGate: params.workflowOutputGate as Record<string, unknown> | undefined,
      workflowExecutionId: params.workflowExecutionId,
      workflowNodeId: params.workflowNodeId,
      createdLog: 'Created by a workflow',
    })
    return { taskId: node.nodeId }
  }

  async getTask(taskId: string): Promise<TaskInfo | null> {
    const workspaceId = await workspaceOfTask(this.store, taskId)
    if (!workspaceId) return null
    const node = await findTaskNode(this.db, workspaceId, taskId)
    if (!node) return null
    return {
      taskId: node.nodeId,
      status: node.state as string,
      outputData: gateDataOfTask(node),
    }
  }
}

// ============================================================================
// TREE TASK CONTROL — ActionBridge → tree (reject tasks, add log entries)
// ============================================================================

/** @spec UTTX-REQ-2 */
export class TreeTaskControl implements BoardControl {
  constructor(
    private db: Db,
    private store: WorkflowStore,
  ) {}

  async setTaskState(
    taskId: string,
    state: 'working' | 'blocked',
    reason: string,
  ): Promise<{ taskId: string; status: string } | null> {
    const workspaceId = await workspaceOfTask(this.store, taskId)
    if (!workspaceId) return null
    const updated = await sendTaskBack(this.db, workspaceId, taskId, state, reason)
    if (!updated) return null
    return { taskId: updated.nodeId, status: state }
  }

  async addProgressNote(taskId: string, text: string): Promise<void> {
    const workspaceId = await workspaceOfTask(this.store, taskId)
    if (!workspaceId) return
    await addTaskLogEntry(this.db, workspaceId, taskId, text, SYSTEM_ACTOR)
  }
}
