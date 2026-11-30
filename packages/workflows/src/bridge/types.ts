/**
 * Board Bridge — Abstraction layer between the Workflow Engine and the Tasks tree.
 *
 * The engine uses this interface to create task nodes and retrieve their
 * state/output. This decouples the engine from the concrete tree implementation.
 * The names (BoardBridge, BoardControl) date from when tasks lived on a board;
 * a task is now a node of the workspace's Tasks tree, under its project node.
 *
 * - InMemoryBoardBridge — for unit tests (no MongoDB needed)
 * - The backend's TreeTaskBridge (services/workflow-bridge.ts) — production
 *
 * Design doc: /opt/teros/docs/workflows/DESIGN.md
 * @spec UTTX-REQ-2
 */

import type { Gate, ArtifactSchema } from '../models/types';

// ============================================================================
// CREATE TASK PARAMETERS
// ============================================================================

/**
 * Parameters for creating a task node via the bridge, including the workflow
 * extension fields (workflowInputGate, workflowOutputGate, etc.).
 */
/**
 * A typed value attached to a task (its input or its deliverable). Owned by the
 * task, not by the workflow — see docs/specs/tasks/artifacts.md.
 */
export interface TaskArtifact {
  /** Artifact type id — null when untyped; "markdown" is the built-in free-text type. */
  schemaId: string | null;
  /** Snapshot of the artifact schema at creation time. */
  schema?: ArtifactSchema;
  /** The value. */
  data?: unknown;
}

export interface CreateTaskParams {
  /** Project node the task is created under */
  projectId: string;

  /** Task title (typically the node's label) */
  title: string;

  /** Short description (typically the node's description) */
  description: string;

  /** Detailed instructions (interpolated with {{variables}} from input data) */
  instructions: string;

  /** Tags for categorization (engine adds workflow-related tags) */
  tags: string[];

  /** Agent to assign the task to (undefined for human tasks) */
  assignedAgentId?: string;

  /**
   * Where the created task lands: a task state (`planning`, `pending`,
   * `working`, `review`, `done`) or the slug of one of the six default board
   * columns, which names its state (`backlog`, `todo`, `in_progress`,
   * `review`, `done`). If not set, the task is created in `planning` (the
   * former Backlog). Read from node.data.targetColumn by the action handler.
   */
  targetColumn?: string;

  // --- Workflow extension fields (from WF2: WorkflowTaskExtensions) ---

  /** Input gate — routing metadata of the node */
  workflowInputGate?: Gate;

  /** Output gate — routing metadata of the node */
  workflowOutputGate?: Gate;

  /** Input artifact of the task: the upstream gate data, typed by the input gate's artifact. */
  input?: TaskArtifact;

  /** Output artifact the task must deliver: type + schema snapshot of the output gate's artifact. */
  output?: TaskArtifact;

  /** Reference to the workflow execution that created this task */
  workflowExecutionId?: string;

  /** Reference to the workflow node that created this task */
  workflowNodeId?: string;
}

// ============================================================================
// TASK INFO
// ============================================================================

/**
 * Information about a task node, returned by the bridge.
 */
export interface TaskInfo {
  taskId: string;

  /** State of the task node (e.g., 'planning', 'working', 'review', 'done') */
  status: string;

  /** Output data produced by the task (the deliverable) */
  outputData?: unknown;
}

// ============================================================================
// BOARD BRIDGE INTERFACE
// ============================================================================

/**
 * Board Bridge — the interface the Workflow Engine uses to interact with the Tasks tree.
 *
 * Methods:
 * - createTask: Create a task node for a workflow action node
 * - getTask: Retrieve a task's state and output data
 */
export interface BoardBridge {
  /**
   * Create a task node under the project node.
   * @returns The created task's ID (its node id)
   */
  createTask(params: CreateTaskParams): Promise<{ taskId: string }>;

  /**
   * Get a task's current state and output data.
   * @returns Task info, or null if the task doesn't exist
   */
  getTask(taskId: string): Promise<TaskInfo | null>;
}
