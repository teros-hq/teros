/**
 * todo actions — mca.teros.todo-list, APIfied.
 *
 * The Workflowy-style outliner used to run inside the MCA container with its
 * own MongoClient against `todo_nodes`. It is now a thin client: every tool
 * forwards to a named action here (`todo/<action>`) and the backend executes
 * it against the SAME collection, with the SAME document shape, ids and
 * indexes — no data migration (datastore-isolation, P1b).
 *
 * SELF-CONTAINED ON PURPOSE. `todo_nodes` is private to this capability
 * (nothing else in the backend reads it) and the todo-list may later leave the
 * Teros core, so this file imports nothing from the sibling capabilities: the
 * id generator, validation helper and error helpers are local copies. Deleting
 * the capability = deleting this file and its registry line.
 *
 * Tenancy model — identical for every action except `ping`:
 *   - The workspace is derived SERVER-SIDE from the verified token; the body
 *     is never consulted for scope (any `workspaceId` the caller sends is
 *     ignored). This preserves today's keying exactly, so no data splits:
 *       * the agent path keyed by `channel.workspaceId`
 *         (message-handler.ts processAgentResponse);
 *       * the window path keyed by `app.ownerId`
 *         (handlers/domains/app/execute-tool.ts getExecutionContext).
 *     `requireTenant` resolves the same values: the app named by the token's
 *     `appId` must be a `mca.teros.todo-list` installation (403 otherwise);
 *     when the callback carries a `channelId` whose channel has a non-empty
 *     `workspaceId`, that is the workspace; otherwise `app.ownerId` is (and it
 *     must be a non-empty string, else 403).
 *   - `ctx.channelId` is trustworthy: it is the URL segment of the
 *     authenticated callback, which the router binds to the authenticated
 *     user (a channel owned by someone else is rejected before any handler
 *     runs), so it is not forgeable from the body. NOTE: today both spawn
 *     paths build the callback URL as `/mca/callback/<appId>`, so in practice
 *     the channel lookup misses and the workspace is `app.ownerId`; the
 *     channel branch becomes live the day the callback URL carries a real
 *     channelId. Once production data confirms that every channel using an
 *     app has `channel.workspaceId === app.ownerId`, strict mode is a one-line
 *     tightening: drop the channel branch and key on `app.ownerId` only.
 *   - Every Mongo operation carries `workspaceId: wsId`; a node of another
 *     workspace answers NOT_FOUND (its existence is not revealed).
 *
 * Result shapes and error codes/messages are EXACTLY what the former MCA tools
 * returned: TodoWindow, the TodoListRenderer and the backend broadcast blocks
 * in execute-tool.ts / agent-loop.ts read `node`, `node.nodeId ?? output.nodeId`
 * and `node.parentId` from them, and the thin client rebuilds the
 * `[CODE] message suggestion` error string from `{ error, code, suggestion }`.
 *
 * Two deliberate behaviour changes versus the direct-Mongo MCA:
 *   1. `search-nodes` ESCAPES the query before building the `$regex`. The old
 *      code passed user input straight to Mongo, so `(` errored and `.*` ran
 *      arbitrary regexes against the backend's database. Semantics change
 *      only for queries containing regex metacharacters (they now match
 *      literally); plain text searches behave as before (case-insensitive
 *      substring).
 *   2. `get-tree` and the `search-nodes` breadcrumb builder load the whole
 *      workspace into memory. That is now capped: a workspace with more than
 *      MAX_WORKSPACE_NODES nodes fails with TOO_MANY_NODES (400) instead of
 *      loading unbounded data into the backend process.
 *
 * States, groups, progress and input/output (docs/specs/tasks/
 * 20261024_todo-improvements-plan.md, task-states spec §7/§7bis):
 *   - A node is a `task` (default; a missing `kind` reads as task) or a
 *     `group` (a non-completable container: no state, progress or output).
 *     A group contains groups and tasks; a task contains only tasks.
 *   - A task has a `state` (planning · pending · working · blocked · review ·
 *     done · cancelled) moved by `set-state` along the human-actor transitions
 *     of §7. `cancelled` (Pablo, 2026-10-30) is reachable from every open
 *     state, reopens to `pending`, leaves the day plan, is ignored by the
 *     autoplay eligibility and contributes nothing to derived progress.
 *     `completed` keeps being written as `state === 'done'` for one release so
 *     older readers keep working; a node without `state` (written before the
 *     20261024_001 migration) reads as done/pending from `completed`.
 *   - `progress` is the reported % (0–100 or null), editable in ANY task
 *     state. Entering `review` or `done` sets it to 100; leaving them for an
 *     open state clears a stored 100 (the automatic value) and keeps any other
 *     value. Readers get the EFFECTIVE progress: the reported value, else 100
 *     for review/done, else derived from the children (mean of their
 *     effective progress, an open task without a report counting 0), else null.
 *   - `input` / `output` are a NodeIO: markdown or a form live on the node; a
 *     file is uploaded to the agent-apps object storage (the same store as
 *     `file_object_put`, served publicly by GET /objects/:objectId) and only
 *     its reference is stored.
 *   - State, progress, kind, input and output changes append a log entry.
 *
 * Dependencies (TODODEP — Option A "ver y respetar", Pablo 2-nov): a task may
 * carry `dependencies` (nodeIds of tasks it waits on, same workspace only —
 * any group, never cross-workspace). A dependency releases when its blocker
 * reaches done or cancelled (review does NOT release — board parity);
 * cycles are rejected at write time (CIRCULAR_DEPENDENCY, clear error) and
 * delete purges every reference (zero orphans). Reads expose per node the
 * derived `blockStatus` (green/orange/red/circular — kept as a read-only data
 * field for agents and clients) plus `blockers` (with state) and `dependents`
 * (the inverse); the autoplay gate (startableTasks) skips waiting tasks with a
 * visible reason and starts them once the blocker releases (≤ the 60 s safety
 * net). The UI no longer paints the three-colour semaforo (Pablo, 17-nov): it
 * draws a single red lock only while a dependency is unresolved, so
 * `blockers` — not `blockStatus` — is what the frontend reads.
 *
 * Day planning ("Por día" view, docs/specs/tasks/20261024_todo-improvements-plan.md):
 *   - A task may be planned for a calendar day: `plannedFor` ('YYYY-MM-DD' or
 *     null), its position in that day's plan `dayOrder` (0..N-1, renumbered
 *     per day by `plan-node`) and an optional `plannedTime` ('HH:MM').
 *   - Days are plain calendar strings in the user's local calendar; the
 *     backend never converts time zones. `get-day` takes the caller's `today`
 *     to decide what is overdue (plannedFor < today and not done).
 *   - Groups are never planned.
 *
 * Assignment ("who does what"): a task may carry `assignee` { kind: 'agent' |
 * 'user', id } — an agent usable in the node's workspace or a member of it —
 * and `assignedAt` (the autoplay queue order). Groups are never assigned.
 *
 * Autoplay (docs/specs/todo/autoplay/spec.md, TODOAP): runners per
 * (workspace, agent) live in `todo_autoplay_runners` and are scheduled by
 * services/todo-autoplay-service.ts (injected through McaActionDeps as
 * `todoAutoplay`). A task carries `channelId` (its conversation), `running`
 * (an agent turn is running in it), `autoWakeCount` (re-wakes since the last
 * progress/state change), `startFailCount` (consecutive failed autoplay
 * starts, TODOAP-REQ-32) and `expectedOutput` (the output it must deliver:
 * format, description, file type or form fields), which `set-output`
 * enforces (OUTPUT_MISMATCH).
 * The runner actions (get-autoplay, set-agent-slots, set-agent-play, set-agent-scope,
 * remove-agent) and set-state's `reply` live here; the
 * scheduling triggers (assign-node, plan-node, set-state) fire the service
 * without waiting for it. Actions that act FOR a person (runner changes,
 * a reply) read the caller from `callerUserId`, which the thin
 * client fills from the tool's execution context (never from tool args); it
 * must be the owner or an active member of the token's workspace.
 *
 * Io shares (docs/specs/todo/output-window.md, TODOOV): share-io,
 * get-io-share and unshare-io resolve the workspace and the caller here and
 * delegate to handlers/domains/todo-share (public links in `shared_files`).
 */

import { randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { FormFieldSchema, FormValuesSchema, type FormField } from '@teros/shared';
import { COLLECTIONS, collection, ensureCollectionIndexes } from '../db';
import type { Collection, Db, Document } from 'mongodb';
import { z, type ZodTypeAny } from 'zod';
import { config } from '../config';
import { CallbackHandlers } from '../services/agent-apps/callback-handlers';
import { resolveVolumeHostPath } from '../lib/volume-path-resolver';
import { McaActionError, getMcaActionDeps, type McaActionCapability, type McaActionCtx } from './index';
import type { TodoAutoplayService } from '../services/todo-autoplay-service';
import type { TaskRunnerRecord } from '../services/terminal/claude-code-runner';
import type { VolumeService } from '../services/volume-service';
import { getIoShare, shareIo, unshareIo } from '../handlers/domains/todo-share';
import { SYSTEM_ACTOR, logEntry, pushLogEntry, resolveActor, type LogActor, type LogEntry, type LogWrite } from './todo-log';
import { TodoSubscriptionService } from '../services/todo-subscription-service';
import { advanceWorkflowOfTask } from '../services/workflow-action-bridge';
import {
  actorFromLogActor,
  emitAgentPlayChanged,
  emitAgentSlotsChanged,
  emitGlobalPlayChanged,
  emitTaskAssigned,
  emitTaskBlocked,
  emitTaskCompleted,
  emitTaskCreated,
  emitTaskDeleted,
  emitTaskDependencyAdded,
  emitTaskDependencyRemoved,
  emitTaskMoved,
  emitTaskOutputDelivered,
  emitTaskPlanned,
  emitTaskProgress,
  emitTaskStarted,
  emitTaskStateChanged,
  emitTaskUnassigned,
  emitTaskUpdated,
} from '../services/todo-event-emitters';

import { TodoActionRegistry } from './todo-actions/registry';
import { registerReadActions } from './todo-actions/read';
import { registerPolicyActions } from './todo-actions/policy';
import { registerScheduleActions } from './todo-actions/schedule';
import { registerReviewActions } from './todo-actions/review';
import { registerWriteActions } from './todo-actions/write';

const MCA_ID = 'mca.teros.todo-list';
const COLLECTION = 'todo_nodes';

/** Hard cap on whole-workspace scans (get-tree, search breadcrumbs). */
const MAX_WORKSPACE_NODES = 10000;

/** Max decoded size of a file uploaded as a node input/output. */
export const MAX_IO_FILE_BYTES = 10 * 1024 * 1024;

/** Max markdown length of a node input/output. */
const MAX_IO_MARKDOWN = 50000;

/** Max number of fields in a node input/output form. */
const MAX_IO_FORM_FIELDS = 50;

// =============================================================================
// Document types (same shape the MCA stored — no migration)
// =============================================================================

export const NODE_STATES = ['planning', 'pending', 'working', 'blocked', 'review', 'done', 'cancelled'] as const;
export type NodeState = (typeof NODE_STATES)[number];
/**
 * The kinds of node. A `project` is a container like a `group` (no state,
 * assignee, reviewer, planned day or output) that also carries a context.
 * @spec UTT-REQ-2
 */
export const NODE_KINDS = ['group', 'task', 'project'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

/**
 * Mongo filter value for `kind` that matches tasks only (a node without
 * `kind` is a task): neither a group nor a project.
 * @spec UTT-REQ-2
 */
export const TASK_KINDS_FILTER: { $nin: NodeKind[] } = { $nin: ['group', 'project'] };

/** Max length of a project's context (the text injected into prompts). @spec UTT-REQ-2 */
export const MAX_PROJECT_CONTEXT = 50000;

/** Max number of tags on a task. @spec UTT-REQ-6 */
export const MAX_TAGS = 50;

/** Max length of one tag. @spec UTT-REQ-6 */
export const MAX_TAG_LENGTH = 100;

/** Days a done task stays in the tree after its completion before it archives itself. @spec UTT-REQ-23 */
export const AUTO_ARCHIVE_AFTER_DAYS = 15;

/**
 * Allowed state transitions for a human actor (task-states spec §7, without
 * the reviewer role: the To Do has no assignee, so the user is owner and
 * evaluator). `pending|working|review → done` is the "Complete" shortcut.
 * `cancelled` (Pablo, 2026-10-30): any OPEN state may cancel ("this task is
 * no longer happening"); `done` never cancels (done is done). A cancelled
 * task reopens to `pending` (like blocked → working, it is not a blind
 * terminal state).
 */
export const STATE_TRANSITIONS: Record<NodeState, readonly NodeState[]> = {
  planning: ['pending', 'cancelled'],
  pending: ['working', 'done', 'planning', 'cancelled'],
  working: ['review', 'blocked', 'pending', 'done', 'cancelled'],
  // A blocked task returns to the state it was blocked from (`blockedFrom`):
  // working or review — allowedTransitionsOf keeps only that one (APO-REQ-8).
  blocked: ['working', 'review', 'planning', 'cancelled'],
  review: ['done', 'working', 'blocked', 'cancelled'],
  done: ['working'],
  cancelled: ['pending'],
};

/**
 * The open states a task can be blocked from, and so return to when
 * unblocked (APO-REQ-8).
 * @spec APO-REQ-8
 */
export const BLOCKED_FROM_STATES = ['working', 'review'] as const;
export type BlockedFrom = (typeof BLOCKED_FROM_STATES)[number];

/**
 * The states a task may move to from where it is: STATE_TRANSITIONS, except
 * that a blocked task unblocks only to the state it was blocked from — a task
 * blocked while in review returns to review, one blocked while working
 * returns to working (APO-REQ-8).
 * @spec APO-REQ-8
 */
export function allowedTransitionsOf(node: Pick<TodoNode, 'kind' | 'state' | 'blockedFrom' | 'completed'>): readonly NodeState[] {
  const from = stateOf(node) as NodeState;
  if (from !== 'blocked') return STATE_TRANSITIONS[from];
  return STATE_TRANSITIONS.blocked.filter(
    (to) => !(BLOCKED_FROM_STATES as readonly NodeState[]).includes(to) || to === node.blockedFrom,
  );
}

/** States a task can be cancelled FROM (every open state; done never cancels). */
export const CANCELLABLE_FROM: readonly NodeState[] = ['planning', 'pending', 'working', 'blocked', 'review'];

/** Data a task starts from / the result it delivers. */
export type NodeIO =
  | { format: 'markdown'; markdown: string }
  | { format: 'form'; fields: FormField[]; values: Record<string, unknown> }
  | { format: 'file'; objectId: string; url: string; name: string; mime: string; size: number };

/** Output formats a task may declare it delivers (TODOAP-REQ-14). */
export const OUTPUT_FORMATS = ['markdown', 'form', 'file'] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

/** File types an expected `file` output may name (TODOAP-REQ-14); `other` = any file. */
export const OUTPUT_FILE_TYPES = ['pdf', 'docx', 'xlsx', 'csv', 'png', 'jpg', 'json', 'md', 'txt', 'html', 'other'] as const;
export type OutputFileType = (typeof OUTPUT_FILE_TYPES)[number];

/**
 * The output a task declares it delivers. `fileType` only with `file`,
 * `fields` (1–40) only with `form`.
 * @spec TODOAP-REQ-14
 */
export interface ExpectedOutput {
  format: OutputFormat;
  description?: string;
  fileType?: OutputFileType;
  fields?: FormField[];
}

/**
 * A single bullet/node in the outliner tree, as stored in `todo_nodes`.
 * @spec TODOAP-REQ-5
 */
export interface PendingApproval {
  requestId: string;
  toolName: string;
}

export interface TodoNode {
  nodeId: string;
  parentId: string | null;
  workspaceId: string;
  text: string;
  description: string;
  instructions: string;
  /** Mirror of `state === 'done'` (compatibility, one release). */
  completed: boolean;
  collapsed: boolean;
  position: number;
  log: LogEntry[];
  createdAt: number;
  updatedAt: number;
  /** Absent = task (every node written before groups existed). */
  kind?: NodeKind;
  /**
   * Projects only: the text injected into the prompt of the conversations
   * linked to the project or started for one of its tasks.
   * @spec UTT-REQ-2
   */
  context?: string;
  /**
   * Tasks only: the task's tags, each stored trimmed and lower-cased, once.
   * Written on every task (the unified-task-tree migration backfills it).
   * @spec UTT-REQ-6
   */
  tags?: string[];
  /** Tasks only. Absent on nodes written before the 20261024_001 migration. */
  state?: NodeState;
  /** Set while `state === 'blocked'`, null otherwise. */
  blockedReason?: string | null;
  /**
   * The state a blocked task was blocked from — where unblocking returns it
   * (working or review); null while not blocked (and on groups and projects).
   * Written on every node; migration 20261126_008_blocked_from backfills it.
   * @spec APO-REQ-8
   */
  blockedFrom: BlockedFrom | null;
  /** Reported progress 0–100 (tasks only). */
  progress?: number | null;
  input?: NodeIO | null;
  /** Tasks only. */
  output?: NodeIO | null;
  /** Day the task is planned for ('YYYY-MM-DD', the user's calendar), tasks only. */
  plannedFor?: string | null;
  /** Position within its planned day (0..N-1). */
  dayOrder?: number | null;
  /** Optional planned time of day ('HH:MM'). */
  plannedTime?: string | null;
  /** Who does it (tasks only). */
  assignee?: Assignee | null;
  /** When the current assignee was set (epoch ms). */
  assignedAt?: number | null;
  /**
   * Who reviews it when it enters `review` (tasks only; TODORV). Absent/empty
   * = manual validation — nobody evaluates (Pablo, 31-oct: the old "owner
   * evaluates" default made no sense), exactly the pre-reviewer behaviour.
   * No migration:
   * nodes written before this field keep working unchanged.
   */
  reviewer?: Assignee | null;
  /** When the current reviewer was set (epoch ms). */
  reviewedAt?: number | null;
  /** Linked conversation, set on the first start and kept afterwards (TODOAP-REQ-5). */
  channelId?: string | null;
  /**
   * The review conversation of an agent reviewer, separate from the work
   * conversation (`channelId`): started by the reviewer's autoplay on the
   * first review round and woken again on every later one. Null until then
   * (and on groups). Written on every node; migration
   * 20261126_007_review_conversation backfills it.
   * @spec APO-REQ-6
   */
  reviewChannelId: string | null;
  /**
   * The current review round waits for a turn of the agent reviewer's
   * autoplay: set when the task enters `review` with an agent reviewer,
   * cleared when the round is delivered to the review conversation or the
   * task leaves `review`. Written on every node; migration
   * 20261126_007_review_conversation backfills it.
   * @spec APO-REQ-6
   */
  reviewPending: boolean;
  /**
   * True while an agent turn runs in the task's review conversation
   * (`reviewChannelId`): the reviewer is reviewing right now. Absent reads
   * as false.
   * @spec TODOAP-REQ-39
   */
  reviewRunning?: boolean;
  /**
   * The engine working this task when it has no conversation (CCR-REQ-8).
   * Mental model (Pablo, 31-oct): the agent is an empty identity/seat; the
   * runner is a pluggable engine — teros-core today, claude-code now, Gemini
   * CLI / Codex later. This field is the seed of a first-class
   * "identity + runner" selector in agent creation.
   * @spec CCR-REQ-8
   */
  runner?: TaskRunnerRecord | null;
  /** True while an agent turn runs in `channelId` (TODOAP-REQ-8). */
  running?: boolean;
  pendingApprovals?: PendingApproval[];
  /** Re-wakes since the last progress/state change (TODOAP-REQ-7). */
  autoWakeCount?: number;
  /** Consecutive failed autoplay starts (TODOAP-REQ-32); any state transition, progress note or successful start resets it. */
  startFailCount?: number;
  /**
   * Set (epoch ms) on an agent's pending task a person moved to working by
   * hand: the task waits first in its agent's autoplay queue, most recent
   * first, whatever its planned day. Written only by set-state; removed by
   * every state transition (the start included). Absent on every other task.
   * @spec APO-REQ-2
   */
  queueHeadAt?: number;
  /** Expected output definition (TODOAP-REQ-14), tasks only. */
  expectedOutput?: ExpectedOutput | null;
  /** Last successful set-output on the node, epoch ms (TODOAP-REQ-17). */
  outputUpdatedAt?: number | null;
  /**
   * nodeIds of the tasks this task waits on (TODODEP — Option A, Pablo
   * 2-nov). Tasks only; a dependency releases when its blocker reaches done
   * or cancelled (review does NOT — board parity). Absent/[] = waits on
   * nothing. Cycles are rejected at write time (add-dependency).
   */
  dependencies?: string[];
  /**
   * True when the node is archived (finished work hidden from the default
   * views). Absent = false — nodes written before the field existed are
   * active. An archived node hides its whole subtree at read time.
   */
  archived?: boolean;
  /** When it was archived (epoch ms); null/absent while active. */
  archivedAt?: number | null;
  /**
   * When it was last restored from the archive (epoch ms); null when it never
   * was. The auto-archive rule leaves a task restored after its completion
   * alone until it is completed again. Written on every node (the
   * unified-task-tree migration backfills it).
   * @spec UTT-REQ-23
   */
  unarchivedAt?: number | null;
  /**
   * When the task finished — reached done or cancelled (epoch ms; powers
   * archive-finished's olderThanDays). Set by the done/cancelled transitions,
   * cleared when the task leaves them; null for open tasks and groups. Nodes
   * that finished before the field existed derive it at read time
   * (completedAtOf: the last done/cancelled log line, else updatedAt).
   */
  completedAt?: number | null;
  /**
   * The workflow execution and node that created the task, and the routing
   * metadata of the node's input and output gates. Carried over as they were
   * on the board task (same names, opaque to the tree); present only on
   * tasks a workflow created.
   * @spec UTT-REQ-19
   */
  workflowExecutionId?: string;
  /** @spec UTT-REQ-19 */
  workflowNodeId?: string;
  /** @spec UTT-REQ-19 */
  workflowInputGate?: Record<string, unknown>;
  /** @spec UTT-REQ-19 */
  workflowOutputGate?: Record<string, unknown>;
}

export interface Assignee {
  kind: 'agent' | 'user';
  id: string;
}

/**
 * The dependency semáforo of a task (TODODEP) — board parity with the
 * board's BlockStatus: green = no dependencies or all released; orange =
 * every blocker started but some unreleased; red = some blocker not started;
 * circular = the task sits on a dependency cycle (defensive — add-dependency
 * prevents them, a direct DB write could still create one).
 */
export type BlockStatus = 'green' | 'orange' | 'red' | 'circular';

/** A dependency as the reads expose it: the node plus its current state. */
export interface DependencyRef {
  nodeId: string;
  text: string;
  state: NodeState | null;
}

/**
 * The project of a node as the reads expose it: the id and the name of its
 * nearest ancestor of kind project.
 * @spec UTT-REQ-4
 */
export interface ProjectRef {
  nodeId: string;
  name: string;
}

/**
 * Lightweight node for get-tree responses (no instructions/log/input/output).
 * @spec UTT-REQ-1
 */
export interface FormattedNode {
  nodeId: string;
  parentId: string | null;
  text: string;
  description: string;
  kind: NodeKind;
  state: NodeState | null;
  blockedReason: string | null;
  /** APO-REQ-8: where a blocked task returns when unblocked (null while not blocked). */
  blockedFrom: BlockedFrom | null;
  completed: boolean;
  collapsed: boolean;
  position: number;
  /** Effective progress (reported, else derived from the children). */
  progress: number | null;
  reportedProgress: number | null;
  hasInput: boolean;
  hasOutput: boolean;
  plannedFor: string | null;
  dayOrder: number | null;
  plannedTime: string | null;
  assignee: Assignee | null;
  reviewer: Assignee | null;
  channelId: string | null;
  /** APO-REQ-6: the review conversation (null until the reviewer's autoplay starts one). */
  reviewChannelId: string | null;
  running: boolean;
  /** TODOAP-REQ-39: a turn runs in the review conversation. */
  reviewRunning: boolean;
  autoWakeCount: number;
  startFailCount: number;
  expectedOutput: ExpectedOutput | null;
  outputUpdatedAt: number | null;
  /** TODODEP — nodeIds this task waits on ([] when none). */
  dependencies: string[];
  /** TODODEP — the semáforo (board parity). */
  blockStatus: BlockStatus;
  /** TODODEP — direct blockers with their current state. */
  blockers: DependencyRef[];
  /** TODODEP — the tasks that wait on this one (the inverse). */
  dependents: DependencyRef[];
  /** Archive: whether this node is archived (absent in default reads when false). */
  archived: boolean;
  /** Archive: when it was archived (epoch ms, null while active). */
  archivedAt: number | null;
  /** Archive: when the task finished — done/cancelled (epoch ms, null while open). */
  completedAt: number | null;
  /** The node's project: its nearest ancestor of kind project (UTT-REQ-4). */
  project: ProjectRef | null;
  /** The task's tags ([] for a group or a project) (UTT-REQ-6). */
  tags: string[];
  childCount: number;
  completedChildren: number;
  children?: FormattedNode[];
}

/** The nodes collection name, for scoped readers outside the capability (CCR-REQ-5). @spec CCR-REQ-5 */
export const TODO_NODES_COLLECTION: string = COLLECTION;

export function nodes(db: Db): Collection<TodoNode> {
  return db.collection<TodoNode>(COLLECTION);
}

// =============================================================================
// Errors
// =============================================================================

/** Domain error (400 unless stated) with the same code/message/suggestion the MCA tools used. */
export function fail(code: string, message: string, suggestion?: string, status = 400): never {
  throw new McaActionError(code, message, status, suggestion);
}

export function notFound(message: string, suggestion?: string): never {
  return fail('NOT_FOUND', message, suggestion, 404);
}

export function nodeNotFound(nodeId: string): never {
  return notFound(`Node "${nodeId}" not found.`);
}

const FORBIDDEN_MSG = 'todo actions require a workspace-owned todo-list app';

function forbidden(): never {
  return fail('FORBIDDEN', FORBIDDEN_MSG, undefined, 403);
}

// =============================================================================
// Ids (copied from the former MCA db.ts — same alphabet, same length)
// =============================================================================

/** Generate a short random ID: `<prefix>_<16 base62 chars>`. */
export function generateId(prefix: string): string {
  const chars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  const bytes = randomBytes(16);
  let id = '';
  for (let i = 0; i < 16; i++) {
    id += chars[bytes[i] % chars.length];
  }
  return `${prefix}_${id}`;
}

// =============================================================================
// Indexes — lazy, once per process (the MCA created them on connect)
// =============================================================================

let indexesReady: Promise<void> | null = null;

/**
 * Create the three `todo_nodes` indexes the MCA used to create at startup.
 * `createIndex` is idempotent; the promise is cached so the work happens once
 * per backend process (and concurrent first calls share it). A failure clears
 * the cache so the next action retries instead of staying broken.
 */
export function ensureTodoIndexes(db: Db): Promise<void> {
  if (!indexesReady) {
    // Declared in src/db/indexes.ts (GOV-4); boot applies them too, this lazy
    // call only covers a process that skipped boot (tests, scripts).
    indexesReady = ensureCollectionIndexes(nodes(db), COLLECTIONS.todoNodes).catch((err) => {
      indexesReady = null;
      throw err;
    });
  }
  return indexesReady;
}

// =============================================================================
// Input validation (same zod schemas the MCA tools validated with)
// =============================================================================

export function validateInput<T extends ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue.path.length > 0 ? issue.path.join('.') : '<input>';
    return fail(
      'INVALID_INPUT',
      `Invalid input at "${path}": ${issue.message}`,
      'Check the tool description for the expected shape.',
    );
  }
  return parsed.data;
}

const StateSchema = z.enum(NODE_STATES);
const KindSchema = z.enum(NODE_KINDS);

/** A list of tags as the caller sends it (stored through normalizeTags). @spec UTT-REQ-6 */
const TagsSchema = z.array(z.string().max(MAX_TAG_LENGTH)).max(MAX_TAGS);

/** Max description length and field count of an expected output (TODOAP-REQ-14). */
const MAX_EXPECTED_DESCRIPTION = 500;
const MAX_EXPECTED_FIELDS = 40;

/** @spec TODOAP-REQ-14 */
const ExpectedOutputSchema = z
  .object({
    format: z.enum(OUTPUT_FORMATS),
    description: z.string().max(MAX_EXPECTED_DESCRIPTION).optional(),
    fileType: z.enum(OUTPUT_FILE_TYPES).optional(),
    fields: z.array(FormFieldSchema).min(1).max(MAX_EXPECTED_FIELDS).optional(),
  })
  .superRefine((v, issue) => {
    if (v.fields !== undefined && v.format !== 'form') {
      issue.addIssue({ code: z.ZodIssueCode.custom, path: ['fields'], message: '"fields" is only valid with format "form"' });
    }
    if (v.fileType !== undefined && v.format !== 'file') {
      issue.addIssue({ code: z.ZodIssueCode.custom, path: ['fileType'], message: '"fileType" is only valid with format "file"' });
    }
  });

export const AddNodeSchema = z.object({
  parentId: z.string().min(1).nullable().optional(),
  text: z.string().min(1).max(2000),
  description: z.string().max(2000).optional(),
  instructions: z.string().max(10000).optional(),
  kind: KindSchema.optional(),
  state: StateSchema.optional(),
  expectedOutput: ExpectedOutputSchema.nullable().optional(),
  /** Projects only (UTT-REQ-2). */
  context: z.string().max(MAX_PROJECT_CONTEXT).optional(),
  /** Tasks only (UTT-REQ-6). */
  tags: TagsSchema.optional(),
});

export const NodeIdSchema = z.object({
  nodeId: z.string().min(1),
});

export const GetTreeSchema = z.object({
  nodeId: z.string().min(1).optional(),
  depth: z.number().int().min(-1).max(100).default(-1),
  /** Only tasks with this assignee, plus their ancestors (the path to them). */
  assignee: z.object({ kind: z.enum(['agent', 'user']), id: z.string().min(1) }).optional(),
  /**
   * Only tasks with this reviewer (any state — the reviewer's "my tasks" view;
   * pair with the UI's review filter for the pending-review slice), plus their
   * ancestors. TODORV.
   */
  reviewer: z.object({ kind: z.enum(['agent', 'user']), id: z.string().min(1) }).optional(),
  /** Include archived nodes (and the subtrees under archived ancestors). Default false. */
  includeArchived: z.boolean().optional(),
  /** Only tasks carrying at least one of these tags, plus their ancestors (UTT-REQ-6). */
  tagsAny: TagsSchema.optional(),
  /** Only tasks carrying every one of these tags, plus their ancestors (UTT-REQ-6). */
  tagsAll: TagsSchema.optional(),
});

export const UpdateNodeSchema = z
  .object({
    nodeId: z.string().min(1),
    text: z.string().min(1).max(2000).optional(),
    description: z.string().max(2000).optional(),
    instructions: z.string().max(10000).optional(),
    expectedOutput: ExpectedOutputSchema.nullable().optional(),
    /** Projects only (UTT-REQ-2). */
    context: z.string().max(MAX_PROJECT_CONTEXT).optional(),
    /** Tasks only: replaces the whole list (UTT-REQ-6). */
    tags: TagsSchema.optional(),
  })
  .refine(
    (v) =>
      v.text !== undefined ||
      v.description !== undefined ||
      v.instructions !== undefined ||
      v.expectedOutput !== undefined ||
      v.context !== undefined ||
      v.tags !== undefined,
    {
      message:
        'At least one of "text", "description", "instructions", "expectedOutput", "context" or "tags" must be provided.',
    },
  );

/**
 * `newParentId` distinguishes OMITTED (undefined → keep the current parent,
 * reorder only) from explicit `null` (move to root). JSON keeps that
 * distinction (a missing key vs. `null`), and so does zod's `.nullable().optional()`.
 */
export const MoveNodeSchema = z.object({
  nodeId: z.string().min(1),
  newParentId: z.string().min(1).nullable().optional(),
  newPosition: z.number().int().min(0).default(0),
});

export const SearchNodesSchema = z.object({
  query: z.string().min(1).max(500),
  /** Include archived nodes in the results. Default false. */
  includeArchived: z.boolean().optional(),
  /** Only tasks carrying at least one of these tags (UTT-REQ-6). */
  tagsAny: TagsSchema.optional(),
  /** Only tasks carrying every one of these tags (UTT-REQ-6). */
  tagsAll: TagsSchema.optional(),
});

export const AddLogEntrySchema = z.object({
  nodeId: z.string().min(1),
  text: z.string().min(1).max(2000),
});

export const SetStateSchema = z.object({
  nodeId: z.string().min(1),
  state: StateSchema,
  reason: z.string().max(2000).optional(),
  /** blocked/review → working only: the operator's answer (TODOAP-REQ-36) or send-back note (TODOAP-REQ-21). */
  reply: z.string().min(1).max(2000).optional(),
  callerUserId: z.string().min(1).optional(),
});

/** A project by its node id (get-project-status). @spec UTT-REQ-12 */
export const ProjectIdSchema = z.object({
  projectId: z.string().min(1),
});

/** How many of the newest events get-project-activity returns. @spec UTTV-REQ-10 */
export const PROJECT_ACTIVITY_EVENTS = 50;
/** How many UTC days of statistics get-project-activity returns, today included. @spec UTTV-REQ-10 */
export const PROJECT_ACTIVITY_DAYS = 7;

/** The counters of a day's statistics that get-project-activity adds up. @spec UTTV-REQ-10 */
export const PROJECT_DAY_COUNTERS = [
  'tasksCreated',
  'tasksMoved',
  'tasksCompleted',
  'tasksBlocked',
  'tasksArchived',
  'tasksStarted',
  'progressNotesPosted',
  'dependenciesAdded',
  'dependenciesRemoved',
  'assignmentsMade',
  'unassignmentsMade',
] as const;

/** list-projects. @spec UTT-REQ-12 */
export const ListProjectsSchema = z.object({
  /** Include archived projects (and those under an archived ancestor). Default false. */
  includeArchived: z.boolean().optional(),
});

/** Archive / unarchive one node (set-archived). */
export const SetArchivedSchema = z.object({
  nodeId: z.string().min(1),
  archived: z.boolean(),
});

/** Bulk-archive finished tasks (archive-finished). */
export const ArchiveFinishedSchema = z.object({
  /** Also archive cancelled tasks (default true). */
  includeCancelled: z.boolean().optional(),
  /** Only archive tasks finished (done/cancelled) at least this many days ago. */
  olderThanDays: z.number().int().min(1).max(3650).optional(),
});

/** Who a person-scoped action acts for (filled by the thin client from the execution context). */
export const CallerSchema = z.object({
  callerUserId: z.string().min(1).optional(),
  /** The calling agent and its conversation, when an agent calls (TODOLG-REQ-1). */
  callerAgentId: z.string().min(1).optional(),
  callerChannelId: z.string().min(1).optional(),
});

export const AgentIdSchema = CallerSchema.extend({ agentId: z.string().min(1).max(200) });

export const SetAgentSlotsSchema = AgentIdSchema.extend({ slots: z.number().int().min(0) });

export const SetAgentPlaySchema = AgentIdSchema.extend({ enabled: z.boolean() });

/** @spec TODOAP-REQ-30 — the workspace's global play/pause (no agentId). */
export const SetGlobalPlaySchema = CallerSchema.extend({ playing: z.boolean() });

/** @spec TODOAP-REQ-22 @spec TODOAP-REQ-33 — `pickUnplanned` left out keeps the runner's value. */
export const SetAgentScopeSchema = AgentIdSchema.extend({
  scopeNodeId: z.string().min(1).nullable(),
  pickUnassigned: z.boolean(),
  pickUnplanned: z.boolean().optional(),
});

export const OpenRunnerTerminalSchema = CallerSchema.extend({ nodeId: z.string().min(1) });

export const IoShareSchema = CallerSchema.extend({ nodeId: z.string().min(1), io: z.enum(['output', 'input']) });

export const UnshareIoSchema = CallerSchema.extend({ shareId: z.string().min(1) });

// ─── Event subscriptions (todo/events spec — board parity) ──────────────────

/** The 15 todo event types (TodoEventType in types/database.ts). */
const TODO_EVENT_TYPES = [
  'task_created',
  'task_started',
  'task_completed',
  'task_blocked',
  'task_state_changed',
  'task_assigned',
  'task_unassigned',
  'task_planned',
  'task_output_delivered',
  'task_progress',
  'task_updated',
  'task_moved',
  'task_deleted',
  'agent_play_changed',
  'agent_slots_changed',
  'global_play_changed',
  'dependency_added',
  'dependency_removed',
] as const;

const TODO_STATES_ENUM = NODE_STATES;

/** Filter of a to-do subscription (TodoSubscriptionFilter in types/database.ts). */
const SubscriptionFilterSchema = z
  .object({
    nodeIds: z.array(z.string().min(1)).optional(),
    assigneeIds: z.array(z.string().min(1)).optional(),
    reviewerIds: z.array(z.string().min(1)).optional(),
    states: z.array(z.enum(TODO_STATES_ENUM)).optional(),
    groupNodeIds: z.array(z.string().min(1)).optional(),
    eventTypes: z.array(z.enum(TODO_EVENT_TYPES)).optional(),
    wakeUpOn: z.array(z.enum(TODO_EVENT_TYPES)).optional(),
  })
  .strict();

export const SubscribeSchema = CallerSchema.extend({
  /** The conversation that receives the events. Defaults to the calling agent's channel. */
  channelId: z.string().min(1).optional(),
  filter: SubscriptionFilterSchema.optional(),
});

export const UnsubscribeSchema = CallerSchema.extend({
  channelId: z.string().min(1).optional(),
});

export const ListSubscriptionsSchema = CallerSchema.extend({
  channelId: z.string().min(1).optional(),
});

export const SetKindSchema = z.object({
  nodeId: z.string().min(1),
  kind: KindSchema,
});

export const SetProgressSchema = z.object({
  nodeId: z.string().min(1),
  progress: z.number().int().min(0).max(100).nullable(),
});

export const ToggleInstructionItemSchema = z.object({
  nodeId: z.string().min(1),
  index: z.number().int().min(0),
});

/** Max base64 length for MAX_IO_FILE_BYTES decoded bytes. */
const MAX_IO_FILE_BASE64 = Math.ceil(MAX_IO_FILE_BYTES / 3) * 4;

/**
 * A NodeIO as the CALLER sends it. Markdown and form are stored as given; a
 * file arrives EITHER as base64 `data` + `name` + `mime` (in-memory files) OR
 * as `path` — an absolute path inside the workspace volume (e.g.
 * '/workspace/roadmap/roadmap.html'): the backend reads the file from the
 * volume and uploads it, so the base64 never travels through the tool-call
 * payload (large files truncated mid-generation otherwise — the roadmap
 * incident, 28-oct). Either way it is stored as an object storage reference
 * `{ objectId, url, name, mime, size }`.
 *
 * The data-or-path check runs in storeIO (not as a zod refinement): zod v3
 * discriminates unions by literal only and chokes on refined members.
 */
const IOInputSchema = z.discriminatedUnion('format', [
  z.object({
    format: z.literal('markdown'),
    markdown: z.string().max(MAX_IO_MARKDOWN),
  }),
  z.object({
    format: z.literal('form'),
    fields: z.array(FormFieldSchema).min(1).max(MAX_IO_FORM_FIELDS),
    values: FormValuesSchema.default({}),
  }),
  z.object({
    format: z.literal('file'),
    name: z.string().min(1).max(255).optional(),
    mime: z.string().min(1).max(255).optional(),
    data: z
      .string()
      .min(1)
      .max(MAX_IO_FILE_BASE64, `File too large (max ${MAX_IO_FILE_BYTES} bytes)`)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/, 'data must be base64 (no data: URL prefix)')
      .optional(),
    /** Absolute path inside the workspace volume ('/workspace/...'); the backend reads and uploads the file. */
    path: z.string().min(1).max(1024).optional(),
  }),
]);
type IOInput = z.infer<typeof IOInputSchema>;

/**
 * An IOInput whose file variant carries a filled name/mime (normalizeFileIO
 * output): the shape checks (outputMismatch, requireOverwrite) and storeIO
 * work on this — name/mime are optional only in what the CALLER may send.
 */
type NormalizedIO =
  | Extract<IOInput, { format: 'markdown' }>
  | Extract<IOInput, { format: 'form' }>
  | (Extract<IOInput, { format: 'file' }> & { name: string; mime: string });

/** A calendar day 'YYYY-MM-DD' that exists (2026-02-30 is rejected). */
const DaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'day must be YYYY-MM-DD')
  .refine((d) => {
    const [y, m, dd] = d.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, dd));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === dd;
  }, 'day is not a valid date');

const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM (24 h)');

/**
 * `time` distinguishes OMITTED (keep the current time) from explicit null
 * (clear it). `index` omitted = append at the end of the day (or keep the
 * current slot when the day does not change).
 */
export const PlanNodeSchema = z.object({
  nodeId: z.string().min(1),
  day: DaySchema.nullable(),
  index: z.number().int().min(0).optional(),
  time: TimeSchema.nullable().optional(),
});

const AssigneeSchema = z.object({
  kind: z.enum(['agent', 'user']),
  id: z.string().min(1).max(200),
});

export const AssignNodeSchema = z.object({
  nodeId: z.string().min(1),
  assignee: AssigneeSchema.nullable(),
});

/**
 * `set-reviewer` (TODORV): same shape as assign-node, for the reviewer role.
 * `reviewer: null` clears it (back to manual validation — nobody evaluates).
 */
export const SetReviewerSchema = z.object({
  nodeId: z.string().min(1),
  reviewer: AssigneeSchema.nullable(),
});

/** TODODEP — make `nodeId` wait on `blockerNodeId`. */
export const AddDependencySchema = z.object({
  nodeId: z.string().min(1),
  blockerNodeId: z.string().min(1),
});

/** TODODEP — `nodeId` stops waiting on `blockerNodeId`. */
export const RemoveDependencySchema = z.object({
  nodeId: z.string().min(1),
  blockerNodeId: z.string().min(1),
});

export const GetDaySchema = z.object({
  day: DaySchema,
  today: DaySchema.optional(),
});

export const SetInputSchema = z.object({
  nodeId: z.string().min(1),
  input: IOInputSchema.nullable(),
  /** Required to replace an existing input that would actually change (see requireOverwrite). */
  overwrite: z.boolean().optional(),
});

export const SetOutputSchema = z.object({
  nodeId: z.string().min(1),
  output: IOInputSchema.nullable(),
  /** Required to replace an existing output that would actually change (see requireOverwrite). */
  overwrite: z.boolean().optional(),
});

// =============================================================================
// Tenancy
// =============================================================================

interface Tenant {
  /** The workspace every query is scoped to. */
  wsId: string;
}

/**
 * Resolve the calling app's workspace from the verified token (see the header
 * for the full rationale). The body is never consulted.
 *
 *   1. `ctx.appId` must name an existing `mca.teros.todo-list` app (403).
 *   2. If the callback carries a `channelId` whose channel has a non-empty
 *      `workspaceId`, that is the workspace (today's agent-path keying).
 *   3. Otherwise `app.ownerId` (today's window-path keying); must be a
 *      non-empty string (403).
 */
export async function requireTenant(db: Db, ctx: McaActionCtx): Promise<Tenant> {
  if (!ctx.appId) return forbidden();
  const app = await db.collection('apps').findOne({ appId: ctx.appId, mcaId: MCA_ID });
  if (!app) return forbidden();

  if (ctx.channelId) {
    const channel = await db
      .collection('channels')
      .findOne({ channelId: ctx.channelId }, { projection: { workspaceId: 1 } });
    const channelWs = channel?.workspaceId;
    if (typeof channelWs === 'string' && channelWs !== '') return { wsId: channelWs };
  }

  const wsId = app.ownerId;
  if (typeof wsId !== 'string' || wsId === '') return forbidden();
  return { wsId };
}

// =============================================================================
// Internal helpers (ported 1:1 from the former MCA db.ts)
// =============================================================================

/** Escape a user string so it matches literally inside a `$regex`. */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Load every node of the workspace (optionally sorted / projected), refusing
 * to load more than MAX_WORKSPACE_NODES. Scope: { workspaceId }.
 */
export async function loadWorkspaceNodes(
  db: Db,
  wsId: string,
  options: { sort?: Document; projection?: Document } = {},
): Promise<TodoNode[]> {
  const all: TodoNode[] = await nodes(db)
    .find({ workspaceId: wsId }, { sort: options.sort, projection: options.projection })
    .limit(MAX_WORKSPACE_NODES + 1)
    .toArray();
  if (all.length > MAX_WORKSPACE_NODES) {
    return fail(
      'TOO_MANY_NODES',
      `This workspace has more than ${MAX_WORKSPACE_NODES} nodes; whole-tree operations are disabled.`,
      'Use get-tree with a nodeId and a small depth, or delete nodes you no longer need.',
    );
  }
  return all;
}

/** Collect all descendant node IDs of a node (not including the node itself). BFS, one query per level node. */
export async function collectSubtree(db: Db, wsId: string, nodeId: string): Promise<string[]> {
  const result: string[] = [];
  const queue = [nodeId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = await nodes(db)
      .find({ workspaceId: wsId, parentId: current })
      .project<{ nodeId: string }>({ nodeId: 1 })
      .toArray();
    for (const child of children) {
      result.push(child.nodeId);
      queue.push(child.nodeId);
    }
  }
  return result;
}

/** Reindex sibling positions to be contiguous 0..N-1 (after a delete / cross-parent move). Does NOT touch updatedAt. */
export async function reindexSiblings(db: Db, wsId: string, parentId: string | null): Promise<void> {
  const siblings = await nodes(db)
    .find({ workspaceId: wsId, parentId: parentId ?? null })
    .sort({ position: 1 })
    .project<{ nodeId: string }>({ nodeId: 1 })
    .toArray();

  const bulkOps = siblings.map((s, i) => ({
    updateOne: {
      filter: { workspaceId: wsId, nodeId: s.nodeId },
      update: { $set: { position: i } },
    },
  }));

  if (bulkOps.length > 0) {
    await nodes(db).bulkWrite(bulkOps);
  }
}

/** Reorder a node within its siblings (same parent). Touches updatedAt on ALL siblings, as before. */
export async function reorderSiblings(
  db: Db,
  wsId: string,
  parentId: string | null,
  nodeId: string,
  newPosition: number,
): Promise<void> {
  const siblings = await nodes(db)
    .find({ workspaceId: wsId, parentId: parentId ?? null })
    .sort({ position: 1 })
    .project<{ nodeId: string }>({ nodeId: 1 })
    .toArray();

  const clampedPos = Math.min(Math.max(0, newPosition), siblings.length - 1);

  const withoutNode = siblings.filter((s) => s.nodeId !== nodeId);
  const node = siblings.find((s) => s.nodeId === nodeId);
  if (!node) return;

  withoutNode.splice(clampedPos, 0, node);

  const bulkOps = withoutNode.map((s, i) => ({
    updateOne: {
      filter: { workspaceId: wsId, nodeId: s.nodeId },
      update: { $set: { position: i, updatedAt: Date.now() } },
    },
  }));

  if (bulkOps.length > 0) {
    await nodes(db).bulkWrite(bulkOps);
  }
}

// =============================================================================
// Kind, state, progress, input/output helpers
// =============================================================================

/** Projection-friendly subset of a node used for progress/children math. */
type NodeCore = Pick<TodoNode, 'nodeId' | 'parentId' | 'completed'> &
  Partial<Pick<TodoNode, 'kind' | 'state' | 'progress'>>;

export function kindOf(node: Pick<TodoNode, 'kind'>): NodeKind {
  return node.kind === 'group' || node.kind === 'project' ? node.kind : 'task';
}

/**
 * A group or a project: a node that holds other nodes and has no state,
 * assignee, reviewer, planned day or output of its own.
 * @spec UTT-REQ-2
 */
export function isContainer(node: Pick<TodoNode, 'kind'>): boolean {
  return kindOf(node) !== 'task';
}

/**
 * Tags as stored: each trimmed and lower-cased, empty ones dropped, each
 * kept once (in order of first appearance).
 * @spec UTT-REQ-6
 */
export function normalizeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase();
    if (tag !== '' && !out.includes(tag)) out.push(tag);
  }
  return out;
}

/** The tags of a node for readers: a task's stored list; a group or a project has none. @spec UTT-REQ-6 */
export function tagsOf(node: Pick<TodoNode, 'kind' | 'tags'>): string[] {
  return isContainer(node) ? [] : (node.tags as string[]);
}

/**
 * Does a task pass a tag filter? `any`: it carries at least one of them;
 * `all`: it carries every one; both given: both must hold. A group or a
 * project never matches (it has no tags).
 * @spec UTT-REQ-6
 */
export function matchesTags(node: Pick<TodoNode, 'kind' | 'tags'>, any: string[] | null, all: string[] | null): boolean {
  if (isContainer(node)) return false;
  const tags = tagsOf(node);
  if (any !== null && !any.some((t) => tags.includes(t))) return false;
  if (all !== null && !all.every((t) => tags.includes(t))) return false;
  return true;
}

/** A caller's tag filter, normalised; null when it was not sent or holds no tag. @spec UTT-REQ-6 */
export function tagFilterOf(tags: string[] | undefined): string[] | null {
  if (tags === undefined) return null;
  const normalized = normalizeTags(tags);
  return normalized.length > 0 ? normalized : null;
}

/**
 * The project of every node in `all` (the full workspace load): its nearest
 * ancestor of kind project, null without one. Memoised walk up the parents.
 * @spec UTT-REQ-4
 */
export function projectMapOf(
  all: Pick<TodoNode, 'nodeId' | 'parentId' | 'kind' | 'text'>[],
): Map<string, ProjectRef | null> {
  const byId = new Map(all.map((n) => [n.nodeId, n]));
  const memo = new Map<string, ProjectRef | null>();
  for (const start of all) {
    // Walk up collecting the chain until a memoised node, a project
    // ancestor, the root or a (corrupt) parent cycle.
    const chain: string[] = [];
    const seen = new Set<string>();
    let found: ProjectRef | null = null;
    let cur: (typeof all)[number] | undefined = start;
    while (cur && !seen.has(cur.nodeId)) {
      if (memo.has(cur.nodeId)) {
        found = memo.get(cur.nodeId) ?? null;
        break;
      }
      seen.add(cur.nodeId);
      chain.push(cur.nodeId);
      const parent: (typeof all)[number] | undefined = cur.parentId ? byId.get(cur.parentId) : undefined;
      if (parent && kindOf(parent) === 'project') {
        found = { nodeId: parent.nodeId, name: parent.text };
        break;
      }
      cur = parent;
    }
    for (const id of chain) memo.set(id, found);
  }
  return memo;
}

/**
 * The project of ONE node: its nearest ancestor of kind project, with the
 * project's context; null without one. One query per ancestor.
 * Scope: { workspaceId, nodeId }.
 * @spec UTT-REQ-4
 */
export async function projectOfNode(
  db: Db,
  wsId: string,
  node: Pick<TodoNode, 'nodeId' | 'parentId'>,
): Promise<(ProjectRef & { context: string }) | null> {
  const seen = new Set<string>([node.nodeId]);
  let parentId = node.parentId ?? null;
  while (parentId !== null && !seen.has(parentId)) {
    seen.add(parentId);
    const parent: Pick<TodoNode, 'nodeId' | 'parentId' | 'kind' | 'text' | 'context'> | null = await nodes(db).findOne(
      { workspaceId: wsId, nodeId: parentId },
      { projection: { _id: 0, nodeId: 1, parentId: 1, kind: 1, text: 1, context: 1 } },
    );
    if (!parent) return null;
    if (kindOf(parent) === 'project') {
      return { nodeId: parent.nodeId, name: parent.text, context: parent.context as string };
    }
    parentId = parent.parentId ?? null;
  }
  return null;
}

/**
 * The project whose context a conversation receives in its prompt: the
 * project the conversation is linked to (`linkedProjectId`, the channel's
 * `projectId`), else the project of the task the conversation was started
 * for (the task whose `channelId` is this conversation). Null when neither
 * applies. Everything is read inside the conversation's workspace.
 * Scope: { workspaceId, nodeId } / { workspaceId, channelId }.
 * @spec UTT-REQ-5
 */
export async function projectContextForChannel(
  db: Db,
  wsId: string,
  channelId: string,
  linkedProjectId: string | null,
): Promise<{ name: string; context: string } | null> {
  if (linkedProjectId !== null) {
    const project = await nodes(db).findOne(
      { workspaceId: wsId, nodeId: linkedProjectId, kind: 'project' },
      { projection: { _id: 0, text: 1, context: 1 } },
    );
    return project ? { name: project.text, context: project.context as string } : null;
  }
  const task = await nodes(db).findOne(
    { workspaceId: wsId, channelId },
    { projection: { _id: 0, nodeId: 1, parentId: 1 } },
  );
  if (!task) return null;
  const project = await projectOfNode(db, wsId, task);
  return project ? { name: project.name, context: project.context } : null;
}

/** A task's state (legacy nodes without `state` read from `completed`); null for a group. */
export function stateOf(node: Pick<TodoNode, 'kind' | 'state' | 'completed'>): NodeState | null {
  if (isContainer(node)) return null;
  return node.state ?? (node.completed ? 'done' : 'pending');
}

/** Whether the node is archived (absent = false — nodes written before the field). */
export function archivedOf(node: Pick<TodoNode, 'archived'>): boolean {
  return node.archived === true;
}

/**
 * When the task finished (done/cancelled), for archive-finished's
 * olderThanDays. The stored `completedAt` when present; a legacy node that
 * finished before the field existed derives it from its log (the last
 * "… → done" / "… → cancelled" entry) or, failing that, its updatedAt.
 * Groups and open tasks have none (null).
 */
export function completedAtOf(node: TodoNode): number | null {
  if (isContainer(node)) return null;
  const state = stateOf(node);
  if (state !== 'done' && state !== 'cancelled') return null;
  if (typeof node.completedAt === 'number') return node.completedAt;
  const log = Array.isArray(node.log) ? node.log : [];
  for (let i = log.length - 1; i >= 0; i--) {
    const text = log[i]?.text ?? '';
    if (text.endsWith('→ done') || text.endsWith('→ cancelled')) {
      return typeof log[i].timestamp === 'number' ? log[i].timestamp : (node.updatedAt ?? null);
    }
  }
  return node.updatedAt ?? null;
}

/**
 * The task in state `working` that keeps `node` from being archived: the
 * node itself when it is a working task, or — for a project, which archives
 * with everything below it — the first non-archived working task at any
 * depth below it. Null when there is none.
 * @spec UTT-REQ-26
 */
export async function workingTaskIn(
  db: Db,
  wsId: string,
  node: Pick<TodoNode, 'nodeId' | 'text' | 'kind' | 'state' | 'completed'>,
): Promise<Pick<TodoNode, 'nodeId' | 'text'> | null> {
  if (stateOf(node) === 'working') return node;
  if (kindOf(node) !== 'project') return null;
  const all = await nodes(db)
    .find({ workspaceId: wsId })
    .project<Pick<TodoNode, 'nodeId' | 'parentId' | 'text' | 'kind' | 'state' | 'completed' | 'archived'>>({
      _id: 0, nodeId: 1, parentId: 1, text: 1, kind: 1, state: 1, completed: 1, archived: 1,
    })
    .toArray();
  const children = new Map<string, typeof all>();
  for (const n of all) {
    if (!n.parentId) continue;
    children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
  }
  const stack = [...(children.get(node.nodeId) ?? [])];
  const walked = new Set<string>();
  while (stack.length > 0) {
    const n = stack.pop() as (typeof all)[number];
    // An archived node and what is below it are already out of the tree.
    if (walked.has(n.nodeId) || archivedOf(n)) continue;
    walked.add(n.nodeId);
    if (stateOf(n) === 'working') return n;
    stack.push(...(children.get(n.nodeId) ?? []));
  }
  return null;
}

/**
 * The IDs hidden by archiving: every archived node plus its whole subtree
 * (archive cascades down at read time — a node is hidden when it or any
 * ancestor is archived). `all` must be the full workspace load.
 */
export function archiveHiddenIds(all: Pick<TodoNode, 'nodeId' | 'parentId' | 'archived'>[]): Set<string> {
  const childrenMap = new Map<string | null, string[]>();
  for (const n of all) {
    const key = n.parentId ?? null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(n.nodeId);
  }
  const hidden = new Set<string>();
  const walk = (id: string) => {
    if (hidden.has(id)) return;
    hidden.add(id);
    for (const kid of childrenMap.get(id) ?? []) walk(kid);
  };
  for (const n of all) {
    if (archivedOf(n)) walk(n.nodeId);
  }
  return hidden;
}

/** Reported progress of a task (null for groups and when unreported). */
export function reportedProgressOf(node: NodeCore): number | null {
  return kindOf(node) === 'task' && typeof node.progress === 'number' ? node.progress : null;
}

/**
 * Effective progress of every node in `all`, memoised: the reported %; else
 * 100 for a task in review or done; else the mean of the children's contributions, where a child
 * contributes its effective progress, an open task without one counts 0, and
 * an empty group is ignored; null when nothing contributes.
 */
export function effectiveProgressMap(all: NodeCore[]): Map<string, number | null> {
  const childrenMap = new Map<string | null, NodeCore[]>();
  for (const n of all) {
    const key = n.parentId ?? null;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(n);
  }
  const memo = new Map<string, number | null>();
  const visiting = new Set<string>();

  function effective(n: NodeCore): number | null {
    if (memo.has(n.nodeId)) return memo.get(n.nodeId)!;
    if (visiting.has(n.nodeId)) return null; // defensive: corrupt parent cycle
    visiting.add(n.nodeId);
    let value: number | null;
    const reported = reportedProgressOf(n);
    const state = stateOf(n);
    if (state === 'cancelled') {
      // A cancelled task does not count (Pablo, 2026-10-30): it contributes
      // nothing to its parent's derived progress, exactly like an empty
      // group is ignored — it neither blocks the parent nor counts as 0.
      value = null;
    } else if (reported !== null) {
      value = reported;
    } else if (state === 'review' || state === 'done') {
      value = 100;
    } else {
      const contributions: number[] = [];
      for (const kid of childrenMap.get(n.nodeId) ?? []) {
        const v = effective(kid);
        if (v !== null) contributions.push(v);
        else if (kindOf(kid) === 'task' && stateOf(kid) !== 'cancelled') contributions.push(0);
      }
      value =
        contributions.length > 0
          ? Math.round(contributions.reduce((a, b) => a + b, 0) / contributions.length)
          : null;
    }
    visiting.delete(n.nodeId);
    memo.set(n.nodeId, value);
    return value;
  }

  for (const n of all) effective(n);
  return memo;
}

/**
 * Load a node's descendants (projection: what progress math needs), one query
 * per tree level, capped at MAX_WORKSPACE_NODES. Scope: { workspaceId }.
 */
export async function loadDescendantCores(db: Db, wsId: string, nodeId: string): Promise<NodeCore[]> {
  const result: NodeCore[] = [];
  let level = [nodeId];
  while (level.length > 0 && result.length <= MAX_WORKSPACE_NODES) {
    const kids = await nodes(db)
      .find({ workspaceId: wsId, parentId: { $in: level } })
      .project<NodeCore>({ _id: 0, nodeId: 1, parentId: 1, completed: 1, kind: 1, state: 1, progress: 1 })
      .toArray();
    result.push(...kids);
    level = kids.map((k) => k.nodeId);
  }
  return result;
}

/**
 * The compact node every new write action answers with (TodoWindow and the
 * WS broadcast read `node.nodeId` / `node.parentId` from it). The autoplay
 * service broadcasts it too.
 * @spec TODOAP-REQ-5
 */
export function nodeSummary(n: TodoNode) {
  return {
    nodeId: n.nodeId,
    parentId: n.parentId,
    text: n.text,
    description: n.description ?? '',
    kind: kindOf(n),
    state: stateOf(n),
    blockedReason: n.blockedReason ?? null,
    // APO-REQ-8: read as required (migration 20261126_008).
    blockedFrom: n.blockedFrom,
    reportedProgress: reportedProgressOf(n),
    completed: n.completed,
    collapsed: n.collapsed,
    position: n.position,
    hasInput: Boolean(n.input),
    hasOutput: Boolean(n.output),
    ...planOf(n),
    assignee: assigneeOf(n),
    assignedAt: assigneeOf(n) ? (n.assignedAt ?? null) : null,
    reviewer: reviewerOf(n),
    reviewedAt: reviewerOf(n) ? (n.reviewedAt ?? null) : null,
    ...autoplayOf(n),
    dependencies: dependenciesOf(n),
    /** UTT-REQ-6: the task's tags ([] for a group or a project). */
    tags: tagsOf(n),
    /** Archive (this file's archive section): the flag and when it finished. */
    archived: archivedOf(n),
    archivedAt: n.archivedAt ?? null,
    completedAt: completedAtOf(n),
    updatedAt: n.updatedAt,
  };
}

/**
 * The autoplay fields of a node, normalised for readers (absent on nodes that
 * never ran): conversation, review conversation, running flag, re-wake count
 * and expected output definition (groups declare none) and when the output
 * was last saved.
 * @spec TODOAP-REQ-14, TODOAP-REQ-17
 * @spec APO-REQ-6
 */
export function autoplayOf(
  n: Pick<TodoNode, 'kind' | 'channelId' | 'reviewChannelId' | 'running' | 'reviewRunning' | 'autoWakeCount' | 'startFailCount' | 'expectedOutput' | 'outputUpdatedAt' | 'runner' | 'pendingApprovals'>,
): {
  channelId: string | null;
  pendingApprovals: PendingApproval[];
  reviewChannelId: string | null;
  runner: TaskRunnerRecord | null;
  running: boolean;
  reviewRunning: boolean;
  autoWakeCount: number;
  startFailCount: number;
  expectedOutput: ExpectedOutput | null;
  outputUpdatedAt: number | null;
} {
  return {
    channelId: n.channelId ?? null,
    pendingApprovals: n.pendingApprovals ?? [],
    // APO-REQ-6: the review conversation, read as required (migration 20261126_007).
    reviewChannelId: n.reviewChannelId,
    // CCR-REQ-8: the pluggable engine working the task (tasks only).
    runner: kindOf(n) === 'task' ? (n.runner ?? null) : null,
    running: n.running === true,
    reviewRunning: n.reviewRunning === true,
    autoWakeCount: typeof n.autoWakeCount === 'number' ? n.autoWakeCount : 0,
    startFailCount: typeof n.startFailCount === 'number' ? n.startFailCount : 0,
    expectedOutput: kindOf(n) === 'task' ? (n.expectedOutput ?? null) : null,
    outputUpdatedAt: typeof n.outputUpdatedAt === 'number' ? n.outputUpdatedAt : null,
  };
}

/** The day-planning fields of a node, normalised (groups are never planned). */
export function planOf(n: Pick<TodoNode, 'kind' | 'plannedFor' | 'dayOrder' | 'plannedTime'>): {
  plannedFor: string | null;
  dayOrder: number | null;
  plannedTime: string | null;
} {
  if (isContainer(n) || !n.plannedFor) return { plannedFor: null, dayOrder: null, plannedTime: null };
  return {
    plannedFor: n.plannedFor,
    dayOrder: typeof n.dayOrder === 'number' ? n.dayOrder : 0,
    plannedTime: n.plannedTime ?? null,
  };
}

/** The assignee of a node, normalised (groups are never assigned). */
export function assigneeOf(n: Pick<TodoNode, 'kind' | 'assignee'>): Assignee | null {
  if (isContainer(n) || !n.assignee || !n.assignee.id) return null;
  return { kind: n.assignee.kind === 'agent' ? 'agent' : 'user', id: n.assignee.id };
}

/**
 * The reviewer of a node, normalised (groups are never reviewed; TODORV).
 * Absent/empty on every node written before the field existed — the owner
 * evaluates, exactly the previous behaviour.
 */
export function reviewerOf(n: Pick<TodoNode, 'kind' | 'reviewer'>): Assignee | null {
  if (isContainer(n) || !n.reviewer || !n.reviewer.id) return null;
  return { kind: n.reviewer.kind === 'agent' ? 'agent' : 'user', id: n.reviewer.id };
}

// =============================================================================
// Dependencies (TODODEP — Option A "ver y respetar", Pablo 2-nov)
// =============================================================================

/**
 * The dependency list of a node, normalised (groups never wait; a non-array
 * or non-string entries read as none).
 */
export function dependenciesOf(n: Pick<TodoNode, 'kind' | 'dependencies'> | null | undefined): string[] {
  if (!n || isContainer(n) || !Array.isArray(n.dependencies)) return [];
  return n.dependencies.filter((id): id is string => typeof id === 'string' && id !== '');
}

/**
 * Does this state release a dependency? done or cancelled (Pablo, 2-nov) —
 * review does NOT release (board parity: a blocker in review is still working
 * toward its verdict). Both can reopen, so an inbound reference is never an
 * orphan: it simply blocks again if the blocker reopens.
 */
function isReleased(state: NodeState | null): boolean {
  return state === 'done' || state === 'cancelled';
}

/**
 * The dependency status of one node from its DIRECT dependencies (no
 * transitive walk): red = some blocker not started (planning/pending); orange
 * = every blocker started (working/blocked/review) but some unreleased; green =
 * no blockers or all released. A blocker that no longer exists is ignored
 * (delete purges the reference — a deleted blocker never keeps a task
 * waiting). `circular` is decided by the graph walks (dependencyStatusMap /
 * loadDependencyFields), not here.
 *
 * Data only since 17-nov: the UI dropped the semaforo (it shows the single red
 * lock from `blockers`), but the field stays in the reads for agents/API
 * consumers that reason about how far a blocker is.
 */
export function blockStatusOf(
  node: Pick<TodoNode, 'kind' | 'dependencies'>,
  byId: Map<string, Pick<TodoNode, 'kind' | 'state' | 'completed'>>,
): BlockStatus {
  const deps = dependenciesOf(node);
  if (deps.length === 0) return 'green';
  let hasInProgress = false;
  for (const depId of deps) {
    const dep = byId.get(depId);
    if (!dep) continue;
    const state = stateOf(dep);
    if (isReleased(state)) continue;
    if (state === 'planning' || state === 'pending') return 'red';
    hasInProgress = true; // working | blocked | review — started, not released
  }
  return hasInProgress ? 'orange' : 'green';
}

/**
 * The semáforo of every node in `all` (get-tree / get-day): blockStatusOf per
 * node plus defensive `circular` marking — add-dependency rejects cycles, but
 * a direct DB write could still create one, and the board marks them too. A
 * blocker that is itself on a cycle can never release, so it reads as red.
 */
export function dependencyStatusMap(all: TodoNode[]): Map<string, BlockStatus> {
  const byId = new Map(all.map((n) => [n.nodeId, n]));

  // White/grey/black DFS over the dependency edges, iterative (a 10 000-node
  // chain must not blow the call stack). `path` holds the current walk.
  const onCycle = new Set<string>();
  const done = new Set<string>();
  for (const root of all) {
    if (done.has(root.nodeId)) continue;
    const onPath = new Set<string>();
    const path: string[] = [];
    const frames: Array<{ id: string; deps: string[]; i: number }> = [];
    const start = (id: string) => {
      onPath.add(id);
      path.push(id);
      frames.push({ id, deps: dependenciesOf(byId.get(id)), i: 0 });
    };
    start(root.nodeId);
    while (frames.length > 0) {
      const f = frames[frames.length - 1];
      if (f.i >= f.deps.length) {
        frames.pop();
        path.pop();
        onPath.delete(f.id);
        done.add(f.id);
        continue;
      }
      const next = f.deps[f.i++];
      if (!byId.has(next) || done.has(next)) continue;
      if (onPath.has(next)) {
        // Back-edge: every node on the path from `next` down is on a cycle.
        const at = path.indexOf(next);
        for (let k = at; k < path.length; k++) onCycle.add(path[k]);
        continue;
      }
      start(next);
    }
  }

  const memo = new Map<string, BlockStatus>();
  const statusOf = (id: string): BlockStatus => {
    const hit = memo.get(id);
    if (hit) return hit;
    memo.set(id, 'green'); // provisional — only re-entered by cycle members, overwritten below
    const node = byId.get(id);
    let value: BlockStatus = 'green';
    if (node) {
      value = blockStatusOf(node, byId);
      if (value !== 'red' && dependenciesOf(node).some((d) => onCycle.has(d))) value = 'red';
      if (onCycle.has(id)) value = 'circular';
    }
    memo.set(id, value);
    return value;
  };
  for (const n of all) statusOf(n.nodeId);
  return memo;
}

/** The inverse dependency edges of `all`: blocker nodeId → the tasks waiting on it. */
export function dependentsMapOf(all: TodoNode[]): Map<string, TodoNode[]> {
  const dependents = new Map<string, TodoNode[]>();
  for (const n of all) {
    for (const depId of dependenciesOf(n)) {
      const list = dependents.get(depId) ?? [];
      list.push(n);
      dependents.set(depId, list);
    }
  }
  return dependents;
}

/** A dependency reference for reads: the node's id, title and current state. */
function dependencyRefOf(
  n: Pick<TodoNode, 'nodeId' | 'text' | 'kind' | 'state' | 'completed'> | undefined,
): DependencyRef | null {
  if (!n) return null;
  return { nodeId: n.nodeId, text: n.text, state: stateOf(n) };
}

/** The dependency fields of a node from precomputed maps (get-tree / get-day). */
export function dependencyFieldsOf(
  n: TodoNode,
  byId: Map<string, TodoNode>,
  depStatus: Map<string, BlockStatus>,
  dependents: Map<string, TodoNode[]>,
): { dependencies: string[]; blockStatus: BlockStatus; blockers: DependencyRef[]; dependents: DependencyRef[] } {
  const deps = dependenciesOf(n);
  return {
    dependencies: deps,
    blockStatus: depStatus.get(n.nodeId) ?? 'green',
    blockers: deps.map((id) => dependencyRefOf(byId.get(id))).filter((r): r is DependencyRef => r !== null),
    dependents: (dependents.get(n.nodeId) ?? [])
      .map((d) => dependencyRefOf(d))
      .filter((r): r is DependencyRef => r !== null),
  };
}

/**
 * Is `target` reachable from `sources` following dependency edges (blocker
 * → its own blockers)? The cycle check of add-dependency (board parity: a
 * clear CIRCULAR_DEPENDENCY error, never a stored cycle) and the defensive
 * `circular` semáforo of get-node both reduce to this reachability walk.
 * Scope: { workspaceId, nodeId } reads, projection dependencies only.
 */
async function dependencyReachable(db: Db, wsId: string, sources: string[], target: string): Promise<boolean> {
  const seen = new Set<string>(sources);
  const queue = [...sources];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === target) return true;
    const doc = await nodes(db).findOne(
      { workspaceId: wsId, nodeId: current },
      { projection: { _id: 0, dependencies: 1 } },
    );
    for (const depId of dependenciesOf(doc)) {
      if (depId === target) return true;
      if (!seen.has(depId)) {
        seen.add(depId);
        queue.push(depId);
      }
    }
  }
  return false;
}

/** Would `nodeId` → `blockerId` close a dependency cycle (self or transitive)? */
export async function wouldCreateCycle(db: Db, wsId: string, nodeId: string, blockerId: string): Promise<boolean> {
  return nodeId === blockerId || (await dependencyReachable(db, wsId, [blockerId], nodeId));
}

/**
 * Delete cleanup (TODODEP): strip every reference to the gone nodes from the
 * workspace's `dependencies` arrays, so no task is left waiting on a missing
 * node — zero orphans ($pull on a missing field is a no-op). The gone nodes'
 * own arrays die with their documents.
 */
export async function purgeDependencyReferences(db: Db, wsId: string, goneIds: string[]): Promise<void> {
  if (goneIds.length === 0) return;
  await nodes(db).updateMany({ workspaceId: wsId }, { $pull: { dependencies: { $in: goneIds } } });
}

/**
 * The dependency fields of ONE node for get-node: direct blockers with their
 * state, the inverse (dependents) and the semáforo (blockStatusOf over the
 * direct blockers — board parity; `circular` only when a direct DB write
 * created a cycle, which add-dependency prevents).
 * Scope: two { workspaceId } finds + the reachability walk when it has deps.
 */
export async function loadDependencyFields(
  db: Db,
  wsId: string,
  node: TodoNode,
): Promise<{ dependencies: string[]; blockStatus: BlockStatus; blockers: DependencyRef[]; dependents: DependencyRef[] }> {
  const deps = dependenciesOf(node);
  const projection = { _id: 0, nodeId: 1, text: 1, kind: 1, state: 1, completed: 1 } as const;
  const dependents = await nodes(db)
    .find({ workspaceId: wsId, dependencies: node.nodeId }, { projection })
    .toArray();
  const blockers =
    deps.length > 0
      ? await nodes(db)
          .find({ workspaceId: wsId, nodeId: { $in: deps } }, { projection })
          .toArray()
      : [];
  const byId = new Map([...blockers, ...dependents].map((n) => [n.nodeId, n]));
  const circular = deps.length > 0 && (await dependencyReachable(db, wsId, deps, node.nodeId));
  return {
    dependencies: deps,
    blockStatus: circular ? 'circular' : blockStatusOf(node, byId),
    blockers: deps.map((id) => dependencyRefOf(byId.get(id))).filter((r): r is DependencyRef => r !== null),
    dependents: dependents
      .map((d) => dependencyRefOf(d))
      .filter((r): r is DependencyRef => r !== null),
  };
}

/**
 * The dependency gate of the autoplay pickups (TODODEP — Option A "ver y
 * respetar"): a candidate with an unresolved dependency — any blocker not
 * done/cancelled — is NOT started; it stays pending with its visible wait
 * (the semáforo + "Espera a" the reads carry) and a later cycle picks it up
 * once the blocker releases. Missing blockers never wait (delete purges
 * them). Exported for todo-autoplay-service (both pickup paths). In-flight
 * work is never interrupted: stuck re-wakes and orphaned working starts are
 * NOT gated — only new starts are.
 */
export async function startableTasks<T extends TodoNode>(
  db: Db,
  wsId: string,
  candidates: T[],
): Promise<{ startable: T[]; waiting: Array<{ node: T; reason: string }> }> {
  const ids = [...new Set(candidates.flatMap((n) => dependenciesOf(n)))];
  if (ids.length === 0) return { startable: candidates, waiting: [] };
  const blockers = await nodes(db)
    .find(
      { workspaceId: wsId, nodeId: { $in: ids } },
      { projection: { _id: 0, nodeId: 1, text: 1, kind: 1, state: 1, completed: 1 } },
    )
    .toArray();
  const byId = new Map<string, TodoNode>(blockers.map((b) => [b.nodeId, b as TodoNode]));
  const startable: T[] = [];
  const waiting: Array<{ node: T; reason: string }> = [];
  for (const n of candidates) {
    const deps = dependenciesOf(n);
    if (deps.length === 0) {
      startable.push(n);
      continue;
    }
    const unresolved: TodoNode[] = [];
    for (const id of deps) {
      const b = byId.get(id);
      if (b && !isReleased(stateOf(b))) unresolved.push(b);
    }
    if (unresolved.length === 0) startable.push(n);
    else {
      waiting.push({
        node: n,
        reason: `waits on ${unresolved.map((b) => `"${b.text}" (${stateOf(b)})`).join(', ')}`,
      });
    }
  }
  return { startable, waiting };
}

/**
 * Release trigger (TODODEP): tasks that just reached done/cancelled may
 * unblock their dependents — run their assignees' scheduling cycles (and the
 * unassigned pickers when a waiting task has no assignee), so a released
 * task starts on the next cycle (≤ the 60 s safety net when the trigger
 * races). Fire-and-forget per dependent, like every scheduling trigger.
 */
export async function scheduleDependentsOf(db: Db, wsId: string, finishedIds: string[]): Promise<void> {
  if (finishedIds.length === 0) return;
  const dependents = await nodes(db)
    .find(
      { workspaceId: wsId, dependencies: { $in: finishedIds }, kind: TASK_KINDS_FILTER },
      { projection: { _id: 0, nodeId: 1, kind: 1, assignee: 1 } },
    )
    .toArray();
  for (const d of dependents) scheduleFor(wsId, d);
  if (dependents.some((d) => !assigneeOf(d))) void autoplay()?.scheduleUnassignedPickers(wsId);
}

/** Today's calendar day in UTC — only a fallback; callers should send their own `today`. */
export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export function notATask(nodeId: string, what: string, kind: NodeKind = 'group'): never {
  return fail(
    'NOT_A_TASK',
    `Node "${nodeId}" is a ${kind}; ${kind}s have no ${what}.`,
    'Convert it to a task first with set-kind, or use a task node.',
  );
}

/** @spec UTT-REQ-3 */
export function projectInTask(): never {
  return fail(
    'PROJECT_IN_TASK',
    'A task cannot contain projects.',
    'Put the project at root level, inside a group or inside another project.',
  );
}

/** @spec UTT-REQ-2 */
export function notAProject(nodeId: string): never {
  return fail(
    'NOT_A_PROJECT',
    `Node "${nodeId}" is not a project; only a project has a context.`,
    'Use a node of kind "project", or convert it with set-kind.',
  );
}

export function groupInTask(): never {
  return fail(
    'GROUP_IN_TASK',
    'A task cannot contain groups.',
    'Put the group at root level or inside another group, or convert the parent to a group with set-kind.',
  );
}

/**
 * Atomic write of one node: `$set` (+ `updatedAt`), optional `$unset` and an
 * optional log entry (text + actor, TODOLG-REQ-1), in a single
 * findOneAndUpdate. `guard` adds conditions to the filter (optimistic
 * concurrency). Scope: { workspaceId, nodeId }.
 * Exported for the autoplay service (channel link, re-wake count).
 * @spec TODOAP-REQ-5
 * @spec TODOLG-REQ-1
 */
export async function writeNode(
  db: Db,
  wsId: string,
  nodeId: string,
  changes: { $set?: Record<string, unknown>; $unset?: string[]; log?: LogWrite; guard?: Document },
): Promise<TodoNode | null> {
  const now = Date.now();
  const update: Document = { $set: { ...(changes.$set ?? {}), updatedAt: now } };
  if (changes.$unset && changes.$unset.length > 0) {
    update.$unset = Object.fromEntries(changes.$unset.map((f) => [f, '']));
  }
  if (changes.log) {
    update.$push = { log: logEntry(changes.log, now) };
  }
  const result = await nodes(db).findOneAndUpdate(
    { ...(changes.guard ?? {}), workspaceId: wsId, nodeId },
    update,
    { returnDocument: 'after' },
  );
  return result || null;
}

/**
 * Auto-escalation (Pablo, 2026-10-25): a task entering `working` pulls its
 * pending ancestors into `working` too, so the parent shows the working tint
 * instead of staying "to do" while work happens inside. Walks up the parentId
 * chain and escalates only ancestors that are tasks in `pending` (the
 * pending → working transition); the first ancestor in any other state —
 * planning, blocked, review, done, already working, a group or a missing
 * node — stops the walk, so a human-set state is never overwritten. Each
 * escalation is its own write with an optimistic guard and the distinguishable
 * log "Auto: child started working". No automatic reverse in v1: a child
 * leaving `working` never degrades its parent.
 */
async function escalatePendingAncestors(db: Db, wsId: string, leafParentId: string | null): Promise<void> {
  let parentId = leafParentId;
  while (parentId !== null) {
    const ancestor = await nodes(db).findOne(
      { workspaceId: wsId, nodeId: parentId },
      { projection: { _id: 0, nodeId: 1, kind: 1, state: 1, parentId: 1, completed: 1 } },
    );
    if (!ancestor || isContainer(ancestor) || stateOf(ancestor) !== 'pending') return;
    // Legacy-aware optimistic guard, same pattern as set-state's own guard.
    const guard: Document = ancestor.state ? { state: 'pending' } : { state: { $exists: false } };
    const escalated = await writeNode(db, wsId, ancestor.nodeId, {
      $set: { state: 'working', completed: false },
      guard,
      log: { text: 'Auto: child started working', actor: SYSTEM_ACTOR },
    });
    if (!escalated) return; // raced with a concurrent change — leave the chain alone
    parentId = ancestor.parentId ?? null;
  }
}

/**
 * The state write every transition goes through — set-state, the autoplay
 * start (TODOAP-REQ-5) and the auto-wake exhaustion (TODOAP-REQ-7):
 *   - `blockedReason` is the reason when entering `blocked`, null otherwise;
 *   - `blockedFrom` is the state the task leaves when entering `blocked`
 *     (working or review — where unblocking returns it, APO-REQ-8), null
 *     otherwise;
 *   - entering review/done sets progress 100, leaving them for an open state
 *     clears a stored 100 (the automatic value) and keeps any other value;
 *   - the re-wake count resets (TODOAP-REQ-7) and leaving `working` clears the
 *     running flag (TODOAP-REQ-8);
 *   - optimistic guard on the state the transition was validated from;
 *   - entering `working` escalates the pending ancestors.
 * Returns the post-write node, or null when the guard missed (CONFLICT).
 * The caller validates the transition and names the actor of the log line
 * (TODOLG-REQ-1). Scope: { workspaceId, nodeId }.
 * @spec TODOAP-REQ-5
 * @spec TODOLG-REQ-1
 * @spec APO-REQ-8
 */
export async function writeStateTransition(
  db: Db,
  wsId: string,
  node: TodoNode,
  to: NodeState,
  options: { reason?: string | null; log?: string; actor: LogActor },
): Promise<TodoNode | null> {
  const from = stateOf(node) as NodeState;
  const reason = options.reason ?? null;
  if (to === 'blocked' && !(BLOCKED_FROM_STATES as readonly NodeState[]).includes(from)) {
    throw new Error(`task ${node.nodeId}: cannot block from "${from}" (only from ${BLOCKED_FROM_STATES.join(' or ')})`);
  }
  const $set: Record<string, unknown> = {
    state: to,
    completed: to === 'done',
    blockedReason: to === 'blocked' ? reason : null,
    blockedFrom: to === 'blocked' ? (from as BlockedFrom) : null,
    autoWakeCount: 0,
    startFailCount: 0,
  };
  // Archive: when the task finished (done/cancelled) and when it left those
  // states. Powers archive-finished's olderThanDays.
  if (to === 'done' || to === 'cancelled') $set.completedAt = Date.now();
  else if (from === 'done' || from === 'cancelled') $set.completedAt = null;
  // Leaving `blocked` spends the Claude Code runner's session-block marker
  // (runner.sessionQuestion — the terminal question its watch blocked on):
  // the block it referred to is gone, and a later block that just happens to
  // reuse the same words must never be mistaken for it and auto-lifted
  // (reminder-loop fix, 1-nov). $unset, not $set: null — a task without a
  // runner record must not grow one.
  // A task waiting at the head of its agent's queue (APO-REQ-2) leaves it on
  // any transition: its start, or any other state change.
  const $unset = [...(from === 'blocked' && to !== 'blocked' ? ['runner.sessionQuestion', 'pendingApprovals'] : []), 'queueHeadAt'];
  // review/done mean "work finished": entering them sets 100%. Leaving them
  // for an open state clears a stored 100 (taken as the automatic value)
  // and keeps any other value a human or agent set.
  const finished = (s: NodeState) => s === 'review' || s === 'done';
  if (finished(to)) $set.progress = 100;
  else if (finished(from) && node.progress === 100) $set.progress = null;
  if (from === 'working' && to !== 'working') $set.running = false;
  // APO-REQ-6: a review round not yet delivered ends when the task leaves review.
  if (from === 'review' && to !== 'review') {
    $set.reviewPending = false;
    // TODOAP-REQ-39: nobody is reviewing a task that left review.
    $set.reviewRunning = false;
  }
  // cancelled (Pablo, 2026-10-30): the task leaves the day plan entirely —
  // it shows in neither the day's list, overdue nor unplanned-open. The
  // stored progress is dropped (a cancelled task reports nothing); reopening
  // to pending starts clean.
  if (to === 'cancelled') {
    $set.plannedFor = null;
    $set.dayOrder = null;
    $set.plannedTime = null;
    $set.progress = null;
    // TODODEP: a cancelled task waits on nothing (it is not happening); like
    // the plan fields, reopening starts clean. Inbound references are KEPT —
    // cancelled releases them (green), and the block returns if it reopens.
    $set.dependencies = [];
  }

  // Optimistic guard: the state we validated the transition from.
  const guard: Document = node.state ? { state: node.state } : { state: { $exists: false } };
  const updated = await writeNode(db, wsId, node.nodeId, {
    $set,
    $unset,
    guard,
    log: { text: options.log ?? `${from} → ${to}${reason ? `: ${reason}` : ''}`, actor: options.actor },
  });
  if (!updated) return null;
  // Auto-escalation (Pablo, 2026-10-25): a task entering `working` pulls
  // its pending ancestors into `working` too (see escalatePendingAncestors).
  if (to === 'working') {
    await escalatePendingAncestors(db, wsId, updated.parentId);
  }
  return updated;
}

/**
 * The auto-archive rule (UTT-REQ-23): in every workspace, a task in state
 * `done` whose completion is AUTO_ARCHIVE_AFTER_DAYS old or older archives
 * itself — only when every task below it is done or cancelled, and together
 * with what is below it. Each archived task gets a log entry by the system
 * and is restored like any archived task (set-archived). The rule emits no
 * to-do event: a pass may archive thousands of tasks (the first one after
 * the board migration does), and none of that is news to a subscribed
 * conversation or an Automate trigger. A task restored after its completion
 * is left alone — as the rule's subject and as part of a parent's subtree —
 * until it is completed again.
 * Completion time: the stored `completedAt` (written by the done transition
 * and by the unified-task-tree migration), derived from the log for nodes
 * that finished before the field existed (completedAtOf).
 * Run by TodoAutoArchiveService once at backend start and once a day; `now`
 * is a parameter for the tests. Returns how many tasks were archived.
 * Scope: one distinct over the done tasks to find the workspaces, then per
 * workspace { workspaceId } reads and { workspaceId, nodeId } writes.
 * @spec UTT-REQ-23
 */
export async function autoArchiveDoneTasks(db: Db, now: number = Date.now()): Promise<{ archived: number }> {
  const cutoff = now - AUTO_ARCHIVE_AFTER_DAYS * 24 * 60 * 60 * 1000;
  const workspaces = await nodes(db).distinct('workspaceId', {
    kind: TASK_KINDS_FILTER,
    archived: { $ne: true },
    $or: [{ state: 'done' }, { state: { $exists: false }, completed: true }],
  });
  let archived = 0;
  for (const wsId of workspaces) {
    if (typeof wsId !== 'string' || wsId === '') continue;
    const all = await nodes(db)
      .find(
        { workspaceId: wsId },
        {
          projection: {
            _id: 0, nodeId: 1, parentId: 1, text: 1, kind: 1, state: 1, completed: 1, log: 1, updatedAt: 1,
            archived: 1, completedAt: 1, unarchivedAt: 1, assignee: 1, channelId: 1,
          },
        },
      )
      .toArray();
    const childrenMap = childrenMapOf(all);
    const descendantsOf = (root: TodoNode): TodoNode[] => {
      const out: TodoNode[] = [];
      const seen = new Set<string>([root.nodeId]);
      const stack = [...(childrenMap.get(root.nodeId) ?? [])];
      while (stack.length > 0) {
        const n = stack.pop()!;
        if (seen.has(n.nodeId)) continue;
        seen.add(n.nodeId);
        out.push(n);
        stack.push(...(childrenMap.get(n.nodeId) ?? []));
      }
      return out;
    };
    // Restored after its completion: not archived again until completed again.
    const restoredSinceCompletion = (n: TodoNode): boolean => {
      const finishedAt = completedAtOf(n);
      return typeof n.unarchivedAt === 'number' && finishedAt !== null && n.unarchivedAt >= finishedAt;
    };
    // Shallowest first: a task that goes with its parent is archived as part
    // of the parent's subtree, whatever order the nodes were read in.
    const byId = new Map(all.map((n) => [n.nodeId, n]));
    const depthOf = (n: TodoNode): number => {
      let depth = 0;
      const seen = new Set<string>([n.nodeId]);
      let parent = n.parentId ? byId.get(n.parentId) : undefined;
      while (parent && !seen.has(parent.nodeId)) {
        seen.add(parent.nodeId);
        depth += 1;
        parent = parent.parentId ? byId.get(parent.parentId) : undefined;
      }
      return depth;
    };
    const topDown = all.map((n) => ({ n, depth: depthOf(n) })).sort((a, b) => a.depth - b.depth);
    const handled = new Set<string>();
    for (const { n: node } of topDown) {
      if (handled.has(node.nodeId) || archivedOf(node) || isContainer(node) || stateOf(node) !== 'done') continue;
      const finishedAt = completedAtOf(node);
      if (finishedAt === null || finishedAt > cutoff || restoredSinceCompletion(node)) continue;
      const below = descendantsOf(node);
      if (below.some((d) => !isContainer(d) && !isReleased(stateOf(d)))) continue;
      const batch = [node, ...below.filter((d) => !archivedOf(d) && !restoredSinceCompletion(d))];
      for (const target of batch) {
        handled.add(target.nodeId);
        const updated = await writeNode(db, wsId, target.nodeId, {
          $set: { archived: true, archivedAt: now },
          guard: { archived: { $ne: true } },
          log: {
            text:
              target.nodeId === node.nodeId
                ? `Archived automatically: done for ${AUTO_ARCHIVE_AFTER_DAYS} days or more`
                : `Archived automatically with "${node.text}"`,
            actor: SYSTEM_ACTOR,
          },
        });
        if (!updated) continue;
        archived += 1;
      }
    }
  }
  return { archived };
}

/** The autoplay service, when the backend wired it (McaActionDeps). */
export function autoplay(): TodoAutoplayService | undefined {
  return getMcaActionDeps().todoAutoplay;
}

export function requireAutoplay(): TodoAutoplayService {
  const svc = autoplay();
  if (!svc) return fail('UNAVAILABLE', 'Tasks autoplay is not available.', undefined, 503);
  return svc;
}

/**
 * The to-do subscription service, when the backend wired it (McaActionDeps).
 * Event emission is best-effort: when the service is missing (tests, partial
 * boot) the mutations still succeed, they just emit nothing.
 */
export function subscriptions(): TodoSubscriptionService | undefined {
  return getMcaActionDeps().todoSubscriptions;
}

/** Output reference for completion events: format + file name/url when set. */
export function outputRefOf(
  node: Pick<TodoNode, 'output'>,
): { format: string; name?: string; url?: string } | null {
  const o = node.output;
  if (!o) return null;
  return o.format === 'file'
    ? { format: o.format, name: o.name, url: o.url }
    : { format: o.format };
}

/**
 * Emit a to-do event for a node mutation — best-effort, never throws, no-op
 * without the subscription service. `node` is the post-mutation document
 * (or a summary carrying the fields the emitters read).
 */
export function emitFor(
  wsId: string,
  node: Pick<TodoNode, 'nodeId' | 'text' | 'parentId' | 'state' | 'assignee' | 'channelId'> | null | undefined,
  emit: (svc: TodoSubscriptionService, wsId: string) => void,
): void {
  if (!node) return;
  const svc = subscriptions();
  if (!svc) return;
  try {
    emit(svc, wsId);
  } catch (err) {
    console.error('[todo] event emission failed:', err);
  }
}

/**
 * Run the scheduling cycle of the agent a task is assigned to, when it is an
 * agent (TODOAP-REQ-18). Fire and forget: the write that triggered it never
 * waits for or fails on scheduling.
 */
export function scheduleFor(wsId: string, node: Pick<TodoNode, 'kind' | 'assignee'>): void {
  const a = assigneeOf(node);
  if (!a || a.kind !== 'agent') return;
  void autoplay()?.scheduleAgentTasks(wsId, a.id);
}

export async function closeRunnerSessions(db: Db, wsId: string, node: TodoNode): Promise<void> {
  const registry = getMcaActionDeps().agentRunners;
  const a = assigneeOf(node);
  if (!registry || !a || a.kind !== 'agent') return;
  const kind = (node as TodoNode & { runner?: { kind?: string } }).runner?.kind;
  const runner = (kind ? registry.get(kind) : null) ?? registry.forAgent({ runner: kind });
  if (!runner) return;
  const ws = await collection(db, COLLECTIONS.workspaces).findOne({ workspaceId: wsId }, { projection: { ownerId: 1 } });
  if (typeof ws?.ownerId !== 'string' || ws.ownerId === '') return;
  await runner.stop(wsId, node, a.id, ws.ownerId).catch((err) => {
    console.error(`[todo] runner: closing the sessions of task ${node.nodeId} failed:`, err);
  });
}

/**
 * The reviewer of a task entering `review` (TODORV — docs/specs/todo/reviewer.md,
 * APO-REQ-6) — and, since Pablo, 1-dic-2026, of a task ALREADY in `review`
 * whose reviewer is (re-)assigned by `set-reviewer`: the round belongs to
 * "task in review + current reviewer", not to the moment of entry. An agent
 * reviewer gets a review round in its autoplay queue: the task is marked
 * `reviewPending` and the reviewer's scheduling cycle runs, which starts the
 * task's review conversation (or wakes it on a later round) at a free slot —
 * nothing is written into the reviewer's latest conversation. A Claude Code
 * reviewer keeps its own review session (CCR-REQ-7, `startReview`). Human
 * reviewers see the task in their pending view (the UI's "mine" filter
 * includes review tasks they review). Fire-and-forget, never throws.
 * @spec APO-REQ-6
 * @spec TODORV-REQ-3
 */
export async function notifyReviewer(db: Db, wsId: string, node: TodoNode): Promise<void> {
  const reviewer = reviewerOf(node);
  if (!reviewer || reviewer.kind !== 'agent') return;
  // CCR-REQ-7 / CCR-REQ-10: a registered runner reviews in its own session,
  // not in a conversation — there is none to inject into.
  const reviewerAgent = await db
    .collection('agents')
    .findOne({ agentId: reviewer.id }, { projection: { runner: 1 } });
  const runnerId = typeof reviewerAgent?.runner === 'string' ? reviewerAgent.runner : '';
  if (runnerId) {
    const runner = getMcaActionDeps().agentRunners?.forAgent(
      reviewerAgent as { runner?: string | null } | null,
    );
    if (!runner) {
      console.warn(`[todo] reviewer ${reviewer.id} is a ${runnerId} runner but no runner is wired`);
      return;
    }
    const ws = await db.collection('workspaces').findOne({ workspaceId: wsId }, { projection: { ownerId: 1 } });
    if (typeof ws?.ownerId !== 'string' || ws.ownerId === '') return;
    runner.startReview(wsId, node, reviewer.id, ws.ownerId).catch((err) => {
      console.error(`[todo] runner ${runnerId}: review session for task ${node.nodeId} failed:`, err);
    });
    return;
  }
  // APO-REQ-6: no note in the reviewer's latest conversation. The review
  // round waits for the reviewer's autoplay, which starts (or wakes) the
  // task's review conversation at its next free slot.
  try {
    const marked = await writeNode(db, wsId, node.nodeId, {
      $set: { reviewPending: true },
      guard: { state: 'review', 'reviewer.kind': 'agent', 'reviewer.id': reviewer.id },
    });
    if (!marked) return; // the task left review (or changed reviewer) meanwhile
    void autoplay()?.scheduleAgentTasks(wsId, reviewer.id);
  } catch (err) {
    console.error('[todo] APO: queuing the review round failed:', err);
  }
}

/**
 * An unassigned task may have become eligible: run the cycle of every playing
 * runner of the workspace that picks up unassigned tasks (TODOAP-REQ-22).
 * Fire and forget, like scheduleFor.
 */
export function scheduleUnassigned(wsId: string, node: Pick<TodoNode, 'kind' | 'assignee'>): void {
  if (isContainer(node) || assigneeOf(node)) return;
  void autoplay()?.scheduleUnassignedPickers(wsId);
}

/**
 * The person an action acts for (`callerUserId`, filled by the thin client
 * from the execution context): must be the owner or an active member of the
 * workspace, else FORBIDDEN. Returns the userId and the workspace role.
 */
export async function requireCaller(
  db: Db,
  wsId: string,
  callerUserId: string | undefined,
): Promise<{ userId: string; role: 'owner' | 'admin' | 'write' | 'read' }> {
  if (!callerUserId) return forbidden();
  const ws = await collection(db, COLLECTIONS.workspaces).findOne({ workspaceId: wsId }, { projection: { ownerId: 1 } });
  if (ws?.ownerId === callerUserId) return { userId: callerUserId, role: 'owner' };
  const m = await collection(db, COLLECTIONS.workspaceMembers)
    .findOne({ workspaceId: wsId, userId: callerUserId, status: { $ne: 'pending' } }, { projection: { role: 1 } });
  if (!m) return forbidden();
  const role = m.role === 'admin' || m.role === 'write' ? m.role : 'read';
  return { userId: callerUserId, role };
}

/**
 * Extensions → MIME types for a file delivered by `path` (name/mime not given).
 * Mirrors the map in http-file-handler.ts; unknown extensions fall back to
 * application/octet-stream.
 */
const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.ts': 'application/typescript',
  '.json': 'application/json',
  '.xml': 'application/xml',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** The workspace volume's VolumeService, injected by server-bootstrap (see getMcaActionDeps). */
function volumeService(): VolumeService {
  const { volumeService: vol } = getMcaActionDeps();
  if (!vol) {
    return fail(
      'UNAVAILABLE',
      'Reading a file from the workspace volume is not available in this deployment.',
      'Deliver the file as base64 `data` instead, or ask the operator to restart the backend with the volume service wired.',
      503,
    );
  }
  return vol;
}

/**
 * Read a `path`-delivered file from the calling workspace's volume and return
 * the pieces storeIO needs: base64 content, name and mime. The path must be
 * absolute and inside the volume's container mount ('/workspace/...') — the
 * same guard family as messaging send-file (resolveVolumeHostPath rejects
 * traversal and non-volume paths).
 */
async function readVolumeFile(
  db: Db,
  ctx: McaActionCtx,
  wsId: string,
  file: { path: string; name?: string; mime?: string },
): Promise<{ data: string; name: string; mime: string }> {
  const p = file.path;
  // The documented contract: an absolute path inside the workspace volume's
  // container mount. resolveVolumeHostPath would join any other path INTO the
  // volume (contained but confusing) — reject it with a clear error instead.
  if (!p.startsWith('/workspace/') && p !== '/workspace') {
    return fail(
      'INVALID_INPUT',
      `path must be an absolute path inside the workspace volume ("/workspace/..."), got "${p}".`,
      'Use a path like "/workspace/report.html".',
    );
  }
  const deps = getMcaActionDeps();
  let hostPath: string;
  try {
    hostPath = await resolveVolumeHostPath(p, wsId, db, volumeService(), deps.workspaceService ?? null);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail('INVALID_INPUT', `Cannot resolve path "${p}" in the workspace volume: ${message}`);
  }
  let size: number;
  try {
    size = (await stat(hostPath)).size;
  } catch {
    return fail('FILE_NOT_FOUND', `File not found in the workspace volume: "${p}".`, 'Write the file first (e.g. with the filesystem tools), then set-output with its path.', 404);
  }
  if (size > MAX_IO_FILE_BYTES) {
    return fail('FILE_TOO_LARGE', `File too large: ${size} bytes (max ${MAX_IO_FILE_BYTES}).`);
  }
  let content: Buffer;
  try {
    content = await readFile(hostPath);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail('FILE_NOT_FOUND', `Could not read "${p}" from the workspace volume: ${message}`, undefined, 404);
  }
  const name = file.name?.trim() || basename(p);
  const mime = file.mime?.trim() || MIME_BY_EXT[extname(name).toLowerCase()] || 'application/octet-stream';
  return { data: content.toString('base64'), name, mime };
}

/**
 * Overwrite protection (roadmap incident, 28-oct): a set-input/set-output that
 * would REPLACE an existing io with a different one is rejected unless the
 * caller passes overwrite: true. Re-delivering the exact same thing (same
 * markdown text, same form field ids) is a no-op and stays allowed —
 * outputLogEntry already treats it as "nothing new". First delivery (no
 * previous io) never needs the flag.
 *
 * The comparison runs on the STORED shape, not the raw input: for a file we
 * cannot compare objectIds before uploading (every upload mints a new one), so
 * any file delivery over an existing io counts as a change and requires the
 * flag; identical markdown text and identical form field-id sets do not.
 */
export function requireOverwrite(
  slot: 'input' | 'output',
  previous: NodeIO | null,
  next: NormalizedIO,
  opts: { overwrite?: boolean; state?: NodeState | null; savedAt?: number | null },
): void {
  if (!previous || opts.overwrite === true) return;
  if (previous.format === next.format) {
    if (next.format === 'markdown' && previous.format === 'markdown' && previous.markdown === next.markdown) return;
    if (next.format === 'form' && previous.format === 'form') {
      const ids = (io: { fields: FormField[] }) => [...new Set(io.fields.map((f) => f.id))].sort().join('\u0000');
      if (ids(previous) === ids(next)) return;
    }
    // file over file: a new upload always mints a new objectId → a change.
  }
  const what = previous.format === 'file' ? `file ${previous.name}` : previous.format;
  const delivered = slot === 'output' && (opts.state === 'review' || opts.state === 'done');
  // A cancelled task does not "deliver" (Pablo, 2026-10-30): its output logs
  // as a plain save, like any open task's.
  let when = delivered ? 'delivered' : 'saved';
  if (opts.savedAt) {
    const d = new Date(opts.savedAt);
    when += ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return fail(
    'OUTPUT_EXISTS',
    `This task already has an ${slot} (${what}, ${when}). Set overwrite: true to replace it, or clear it first with set-${slot} null.`,
    'Read the node with get-node, decide deliberately, then re-send with overwrite: true if you really want to replace it.',
  );
}

/**
 * Fill a file io's name/mime from its path (when the caller omitted them) so
 * the shape checks see the same values storeIO will store. Pure — no
 * filesystem access. A data-delivered file still needs explicit name and mime
 * (the pre-path contract); only a path can infer them.
 */
export function normalizeFileIO(io: IOInput): NormalizedIO {
  if (io.format !== 'file') return io;
  // Fail fast on a malformed file io — before the overwrite guard, so a bad
  // shape never masquerades as a refusal to overwrite.
  if (!io.data && !io.path) {
    return fail('INVALID_INPUT', 'A file io needs either data (base64) or path (inside the workspace volume).');
  }
  if (io.data && io.path) {
    return fail('INVALID_INPUT', 'Provide either data or path for a file io, not both.');
  }
  if (io.data && (!io.name?.trim() || !io.mime?.trim())) {
    return fail('INVALID_INPUT', 'A file io sent as data needs name and mime (they are optional only with path).');
  }
  const name = io.name?.trim() || (io.path ? basename(io.path) : '');
  const mime = io.mime?.trim() || (io.path ? MIME_BY_EXT[extname(name).toLowerCase()] || 'application/octet-stream' : '');
  if (!name || !mime) {
    return fail('INVALID_INPUT', 'A file io needs either data (with name and mime) or path (inside the workspace volume).');
  }
  return { ...io, name, mime };
}

/**
 * Turn a caller NodeIO into the stored NodeIO. A file is uploaded to the
 * agent-apps object storage (the `file_object_put` implementation, namespaced
 * by the todo app id as installationId) and replaced by its reference.
 */
export async function storeIO(
  db: Db,
  ctx: McaActionCtx,
  wsId: string,
  nodeId: string,
  slot: 'input' | 'output',
  io: NormalizedIO,
): Promise<NodeIO> {
  if (io.format === 'markdown') return { format: 'markdown', markdown: io.markdown };
  if (io.format === 'form') {
    const ids = new Set<string>();
    for (const field of io.fields) {
      if (ids.has(field.id)) fail('INVALID_INPUT', `Duplicate form field id "${field.id}".`);
      ids.add(field.id);
    }
    for (const key of Object.keys(io.values)) {
      if (!ids.has(key)) fail('INVALID_INPUT', `Form value "${key}" has no matching field.`);
    }
    return { format: 'form', fields: io.fields, values: io.values };
  }

  // A file arrives as base64 `data` or as a volume `path` the backend reads.
  if (!io.data && !io.path) {
    return fail('INVALID_INPUT', 'A file io needs either data (base64) or path (inside the workspace volume).');
  }
  if (io.data && io.path) {
    return fail('INVALID_INPUT', 'Provide either data or path for a file io, not both.');
  }
  const file = io.path
    ? await readVolumeFile(db, ctx, wsId, { path: io.path, name: io.name, mime: io.mime })
    : { data: io.data!, name: io.name, mime: io.mime };

  const size = Buffer.byteLength(file.data, 'base64');
  if (size > MAX_IO_FILE_BYTES) {
    fail('FILE_TOO_LARGE', `File too large: ${size} bytes (max ${MAX_IO_FILE_BYTES}).`);
  }
  const store = new CallbackHandlers({
    db,
    objectStoragePath: config.agentApps.objectStoragePath,
    maxObjectSize: MAX_IO_FILE_BYTES,
  });
  const put = await store.handle({
    type: 'file_object_put',
    installationId: ctx.appId as string,
    data: file.data,
    contentType: file.mime,
    metadata: { workspaceId: wsId, nodeId, slot, name: file.name },
  });
  if (!put.success || !('objectId' in put) || !('url' in put)) {
    const reason = 'error' in put && put.error ? put.error : 'unknown error';
    return fail('UPLOAD_FAILED', `Could not store the file: ${reason}`, undefined, 500);
  }
  return { format: 'file', objectId: put.objectId, url: put.url, name: file.name, mime: file.mime, size };
}

/** Short human description of a NodeIO for the log ("markdown", "form", "file report.pdf"). */
/** Extensions and mime types each expected file type accepts (TODOAP-REQ-15). */
const FILE_TYPE_MATCH: Record<Exclude<OutputFileType, 'other'>, { ext: string[]; mime: string[] }> = {
  pdf: { ext: ['pdf'], mime: ['application/pdf'] },
  docx: { ext: ['docx'], mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'] },
  xlsx: { ext: ['xlsx'], mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'] },
  csv: { ext: ['csv'], mime: ['text/csv'] },
  png: { ext: ['png'], mime: ['image/png'] },
  jpg: { ext: ['jpg', 'jpeg'], mime: ['image/jpeg'] },
  json: { ext: ['json'], mime: ['application/json'] },
  md: { ext: ['md', 'markdown'], mime: ['text/markdown'] },
  txt: { ext: ['txt'], mime: ['text/plain'] },
  html: { ext: ['html', 'htm'], mime: ['text/html'] },
};

/**
 * What differs between an output and the task's expected output, or null when
 * it matches: the format; for `file`, the file type (the name's extension or
 * the mime must be one the type accepts; `other` accepts any); for `form`, a
 * required field of the definition that is missing or a field not in it
 * (optional fields may be omitted).
 * @spec TODOAP-REQ-15
 */
export function outputMismatch(expected: ExpectedOutput, output: NormalizedIO): string | null {
  if (output.format !== expected.format) {
    return `expected format "${expected.format}", got "${output.format}"`;
  }
  if (output.format === 'file' && expected.fileType && expected.fileType !== 'other') {
    const match = FILE_TYPE_MATCH[expected.fileType];
    const dot = output.name.lastIndexOf('.');
    const ext = dot >= 0 ? output.name.slice(dot + 1).toLowerCase() : '';
    const mime = output.mime.toLowerCase().split(';')[0].trim();
    if (!match.ext.includes(ext) && !match.mime.includes(mime)) {
      return `expected a ${expected.fileType} file, got "${output.name}" (${output.mime})`;
    }
  }
  if (output.format === 'form' && expected.fields) {
    const given = new Set(output.fields.map((f) => f.id));
    const defined = new Set(expected.fields.map((f) => f.id));
    const missing = expected.fields.filter((f) => f.required === true && !given.has(f.id)).map((f) => f.id);
    const extra = output.fields.filter((f) => !defined.has(f.id)).map((f) => f.id);
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing required field(s) ${missing.map((id) => `"${id}"`).join(', ')}`);
    if (extra.length > 0) parts.push(`field(s) not in the definition ${extra.map((id) => `"${id}"`).join(', ')}`);
    if (parts.length > 0) return parts.join('; ');
  }
  return null;
}

/**
 * The log entry a set-output writes, or null for a save that only changes the
 * values of an existing form while the task is open. It is written only when
 * there was no output, the output is cleared, the format changes, a form's
 * set of field ids changes, a file's stored object changes, a markdown's text
 * changes, or the task is in review/done.
 * @spec TODOAP-REQ-17
 */
export function outputLogEntry(previous: NodeIO | null, next: NodeIO | null, state: NodeState | null): string | null {
  if (!next) return 'Output cleared';
  const entry = `Output delivered · ${describeIO(next)}`;
  if (!previous || previous.format !== next.format || state === 'review' || state === 'done') return entry;
  if (previous.format === 'form' && next.format === 'form') {
    const ids = (io: { fields: FormField[] }) => [...new Set(io.fields.map((f) => f.id))].sort().join('\u0000');
    return ids(previous) !== ids(next) ? entry : null;
  }
  if (previous.format === 'file' && next.format === 'file') return previous.objectId !== next.objectId ? entry : null;
  if (previous.format === 'markdown' && next.format === 'markdown') return previous.markdown !== next.markdown ? entry : null;
  return entry;
}

export function describeIO(io: NodeIO): string {
  return io.format === 'file' ? `file ${io.name}` : io.format;
}

/** Markdown task-list item: `- [ ] text`, `* [x] text`, `1. [ ] text`. */
const CHECKBOX_LINE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\].*)$/;
const FENCE_LINE = /^\s*(`{3,}|~{3,})/;

/**
 * Toggle the `index`-th (0-based) markdown checkbox of `markdown`, skipping
 * fenced code blocks. Returns null when there is no such item.
 */
export function toggleChecklistItem(
  markdown: string,
  index: number,
): { markdown: string; checked: boolean; text: string } | null {
  const lines = markdown.split('\n');
  let inFence = false;
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE_LINE.test(lines[i])) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = lines[i].match(CHECKBOX_LINE);
    if (!m) continue;
    if (seen++ !== index) continue;
    const checked = m[2] === ' ';
    lines[i] = `${m[1]}${checked ? 'x' : ' '}${m[3]}`;
    return { markdown: lines.join('\n'), checked, text: m[3].slice(1).trim() };
  }
  return null;
}

/** Owner or active member of the workspace (the owner is implicit, never a member row). */
async function isWorkspaceMember(db: Db, wsId: string, userId: string): Promise<boolean> {
  const ws = await db.collection('workspaces').findOne({ workspaceId: wsId }, { projection: { ownerId: 1 } });
  if (ws?.ownerId === userId) return true;
  const m = await db
    .collection('workspace_members')
    .findOne({ workspaceId: wsId, userId, status: { $ne: 'pending' } }, { projection: { _id: 1 } });
  return Boolean(m);
}

/**
 * Validate an assignee for the node's workspace and return its display name:
 *   - user: the workspace owner or an active member;
 *   - agent: an agent of the workspace, or a superagent (no workspace) whose
 *     owner is the owner / an active member of it (the per-user rule of
 *     services/channel-authz usableAgentFilter, for everyone in the workspace).
 * Anything else fails with INVALID_ASSIGNEE (existence of other workspaces'
 * agents/users is not revealed).
 */
export async function resolveAssignee(db: Db, wsId: string, a: Assignee): Promise<string> {
  const invalid = (): never =>
    fail(
      'INVALID_ASSIGNEE',
      `${a.kind === 'agent' ? 'Agent' : 'User'} "${a.id}" cannot be assigned in this workspace.`,
      a.kind === 'agent'
        ? 'Use an agent of this workspace (or a personal agent of one of its members).'
        : 'Use the userId of the workspace owner or of an active member.',
    );
  if (a.kind === 'user') {
    if (!(await isWorkspaceMember(db, wsId, a.id))) return invalid();
    const u = await db.collection('users').findOne({ userId: a.id }, { projection: { profile: 1, email: 1 } });
    return (u?.profile?.displayName as string) || (u?.profile?.email as string) || a.id;
  }
  const agent = await db
    .collection('agents')
    .findOne({ agentId: a.id }, { projection: { workspaceId: 1, ownerId: 1, name: 1, fullName: 1 } });
  if (!agent) return invalid();
  const agentWs = agent.workspaceId;
  if (typeof agentWs === 'string' && agentWs !== '') {
    if (agentWs !== wsId) return invalid();
  } else if (typeof agent.ownerId !== 'string' || !(await isWorkspaceMember(db, wsId, agent.ownerId))) {
    return invalid();
  }
  return (agent.name as string) || (agent.fullName as string) || a.id;
}

/**
 * Renumber a day's plan to contiguous dayOrder 0..N-1, keeping the current
 * order (ties by tree position). Does NOT touch updatedAt.
 * Scope: { workspaceId, plannedFor }.
 */
export async function renumberDay(db: Db, wsId: string, day: string): Promise<void> {
  const list = await nodes(db)
    .find({ workspaceId: wsId, plannedFor: day })
    .sort({ dayOrder: 1, position: 1 })
    .project<{ nodeId: string }>({ nodeId: 1 })
    .toArray();
  const ops = list.map((n, i) => ({
    updateOne: { filter: { workspaceId: wsId, nodeId: n.nodeId }, update: { $set: { dayOrder: i } } },
  }));
  if (ops.length > 0) await nodes(db).bulkWrite(ops);
}

/** A task as the day view lists it: the row fields plus its ancestors' titles. */
export interface DayTask {
  nodeId: string;
  parentId: string | null;
  text: string;
  state: NodeState;
  blockedReason: string | null;
  /** APO-REQ-8: where a blocked task returns when unblocked (null while not blocked). */
  blockedFrom: BlockedFrom | null;
  progress: number | null;
  reportedProgress: number | null;
  plannedFor: string | null;
  dayOrder: number | null;
  plannedTime: string | null;
  hasOutput: boolean;
  assignee: Assignee | null;
  reviewer: Assignee | null;
  channelId: string | null;
  /** APO-REQ-6: the review conversation (null until the reviewer's autoplay starts one). */
  reviewChannelId: string | null;
  running: boolean;
  /** TODOAP-REQ-39: a turn runs in the review conversation. */
  reviewRunning: boolean;
  autoWakeCount: number;
  startFailCount: number;
  expectedOutput: ExpectedOutput | null;
  outputUpdatedAt: number | null;
  /** TODODEP — nodeIds this task waits on ([] when none). */
  dependencies: string[];
  /** TODODEP — the semáforo (board parity). */
  blockStatus: BlockStatus;
  /** TODODEP — direct blockers with their current state. */
  blockers: DependencyRef[];
  /** TODODEP — the tasks that wait on this one (the inverse). */
  dependents: DependencyRef[];
  /** The task's project: its nearest ancestor of kind project (UTT-REQ-4). */
  project: ProjectRef | null;
  /** The task's tags (UTT-REQ-6). */
  tags: string[];
  /** Ancestor titles, root first ("Teros", "Launch"). */
  path: string[];
}

/** parentId (null = root) → children, in the order of `all`. */
export function childrenMapOf(all: TodoNode[]): Map<string | null, TodoNode[]> {
  const map = new Map<string | null, TodoNode[]>();
  for (const n of all) {
    const key = n.parentId ?? null;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(n);
  }
  return map;
}

/**
 * The tasks below a project at any depth (hidden — archived — ones left out)
 * and how many there are per state.
 * @spec UTT-REQ-12
 */
export function projectStatusOf(
  project: TodoNode,
  childrenMap: Map<string | null, TodoNode[]>,
  hidden: Set<string>,
): { counts: Record<NodeState, number>; total: number; tasks: TodoNode[] } {
  const counts = Object.fromEntries(NODE_STATES.map((st) => [st, 0])) as Record<NodeState, number>;
  const tasks: TodoNode[] = [];
  const seen = new Set<string>([project.nodeId]);
  const stack = [...(childrenMap.get(project.nodeId) ?? [])];
  while (stack.length > 0) {
    const n = stack.shift()!;
    if (seen.has(n.nodeId) || hidden.has(n.nodeId)) continue;
    seen.add(n.nodeId);
    const state = stateOf(n);
    if (state !== null) {
      counts[state] += 1;
      tasks.push(n);
    }
    stack.unshift(...(childrenMap.get(n.nodeId) ?? []));
  }
  return { counts, total: tasks.length, tasks };
}

/**
 * Build the nested tree from the whole workspace (already loaded, sorted by
 * position). depth = -1: unlimited; 0: root level only (children omitted);
 * N: N levels below. With rootId, returns `[root]` or `[]` (no error).
 */
export function buildFormattedTree(
  allNodes: TodoNode[],
  rootId: string | null,
  depth: number,
  projects: Map<string, ProjectRef | null>,
): FormattedNode[] {
  const childrenMap = new Map<string | null, TodoNode[]>();
  for (const n of allNodes) {
    const key = n.parentId;
    if (!childrenMap.has(key)) childrenMap.set(key, []);
    childrenMap.get(key)!.push(n);
  }
  const progress = effectiveProgressMap(allNodes);
  // TODODEP: the semáforo of every node (computed over the WHOLE workspace
  // load — scoping must not change who waits on whom) and the inverse edges.
  const byId = new Map(allNodes.map((n) => [n.nodeId, n]));
  const depStatus = dependencyStatusMap(allNodes);
  const dependents = dependentsMapOf(allNodes);

  function format(n: TodoNode): FormattedNode {
    const kids = childrenMap.get(n.nodeId) ?? [];
    return {
      nodeId: n.nodeId,
      parentId: n.parentId,
      text: n.text,
      description: n.description ?? '',
      kind: kindOf(n),
      state: stateOf(n),
      blockedReason: n.blockedReason ?? null,
      blockedFrom: n.blockedFrom,
      completed: n.completed,
      collapsed: n.collapsed,
      position: n.position,
      progress: progress.get(n.nodeId) ?? null,
      reportedProgress: reportedProgressOf(n),
      hasInput: Boolean(n.input),
      hasOutput: Boolean(n.output),
      ...planOf(n),
      assignee: assigneeOf(n),
      reviewer: reviewerOf(n),
      ...autoplayOf(n),
      ...dependencyFieldsOf(n, byId, depStatus, dependents),
      archived: archivedOf(n),
      archivedAt: n.archivedAt ?? null,
      completedAt: completedAtOf(n),
      project: projects.get(n.nodeId) ?? null,
      tags: tagsOf(n),
      childCount: kids.length,
      completedChildren: kids.filter((k) => stateOf(k) === 'done').length,
    };
  }

  function buildTree(parentId: string | null, currentDepth: number): FormattedNode[] {
    const children = childrenMap.get(parentId) ?? [];
    const canRecurse = depth === -1 || currentDepth < depth;
    return children.map((n) => {
      const base = format(n);
      if (canRecurse && base.childCount > 0) {
        const kids = buildTree(n.nodeId, currentDepth + 1);
        return { ...base, children: kids };
      }
      return base;
    });
  }

  if (rootId) {
    const rootNode = allNodes.find((n) => n.nodeId === rootId);
    if (!rootNode) return [];
    const base = format(rootNode);
    const canRecurse = depth === -1 || depth > 0;
    if (canRecurse && base.childCount > 0) {
      const tree = buildTree(rootId, 1);
      return [{ ...base, children: tree }];
    }
    return [base];
  }

  return buildTree(null, 0);
}

// =============================================================================
// Capability
// =============================================================================

const todoActionRegistry = new TodoActionRegistry();
registerReadActions(todoActionRegistry);
registerPolicyActions(todoActionRegistry);
registerScheduleActions(todoActionRegistry);
registerReviewActions(todoActionRegistry);
registerWriteActions(todoActionRegistry);

export const todoCapability: McaActionCapability = {
  mcaId: MCA_ID,
  actions: todoActionRegistry.toRecord(),
};

/** Io shares are for owner/admin/write members; a read member is FORBIDDEN (TODOOV-REQ-4). */
export async function requireShareWriter(db: Db, wsId: string, callerUserId: string | undefined): Promise<string> {
  const caller = await requireCaller(db, wsId, callerUserId);
  if (caller.role === 'read') {
    fail('FORBIDDEN', 'Read members cannot share task outputs.', undefined, 403);
  }
  return caller.userId;
}

/** Runner changes are for owner/admin/write members; read members only list (TODOAP-REQ-2). */
export async function requireRunnerWriter(db: Db, wsId: string, callerUserId: string | undefined): Promise<void> {
  const caller = await requireCaller(db, wsId, callerUserId);
  if (caller.role === 'read') {
    fail('FORBIDDEN', 'Read members cannot change autoplay runners.', undefined, 403);
  }
}
