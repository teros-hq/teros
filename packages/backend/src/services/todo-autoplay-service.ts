/**
 * To Do Autoplay — agents pick up their planned tasks.
 * See: docs/specs/todo/autoplay/spec.md (TODOAP).
 *
 * The board autoplay (services/autoplay-service.ts) transplanted to the To Do
 * tree, method by method: per (workspace, agent) runners with slots and play,
 * a scheduling cycle that re-wakes stuck tasks, starts orphaned working ones
 * and starts eligible ones, the auto-wake cap, a 60 s safety-net scheduler and
 * the zombie running-flag clean-up. Differences with the board are the tree's
 * own rules:
 *   - eligible = a task in `pending`, assigned to the agent and planned for
 *     today or an earlier day (server local date);
 *   - orphaned = a task in `working`, assigned to the agent, with NO linked
 *     conversation (worked by hand, or sent back from review / unblocked
 *     without one): started with a fresh conversation, whatever its day
 *     (TODOAP-REQ-27), after stuck tasks and before pending ones;
 *   - starting moves the task to `working` through the same state write as
 *     set-state (todo.ts writeStateTransition), so pending ancestors escalate;
 *   - a start that cannot create/link the conversation is rolled back with the
 *     error's text in the log, and after `startFailCap` (default 2) consecutive
 *     failed starts the task is BLOCKED with the error as the reason
 *     (TODOAP-REQ-32) — a failed start never becomes a silent retry loop;
 *   - every server-side node write is broadcast as `todo_node_changed` to
 *     every member of the workspace (`todo:${userId}`).
 *
 * Review rounds (APO-REQ-6): a task entering review with an agent reviewer
 * waits in that reviewer's queue (`reviewPending`); the reviewer's cycle
 * starts the task's review conversation (`reviewChannelId`) at a free slot,
 * after stuck and orphaned work and before new tasks, and wakes the same
 * conversation on every later round. A running review turn holds a slot.
 *
 * Runner scope (TODOAP-REQ-22): a runner with `pickUnassigned` also picks up
 * unassigned eligible tasks under its scope group (the whole tree when
 * `scopeNodeId` is null), after its own tasks, claiming each one atomically.
 *
 * Core function: scheduleAgentTasks(workspaceId, agentId)
 * Triggered by (TODOAP-REQ-18):
 *   1. todo set-agent-play (enabled) / set-agent-slots (slots > 0 while playing)
 *   2. todo assign-node (to an agent), plan-node, set-state into pending/review/done
 *   3. Periodic scheduler (every 60 s safety net, after the zombie clean-up)
 * The end of an agent turn does NOT trigger it, exactly like the board: a task
 * left `working` is re-woken by the next cycle (stuck tasks first), so a
 * one-slot runner stays on the same task until it finishes or is auto-blocked.
 *
 * Dependency gate (TODODEP — Option A "ver y respetar", Pablo 2-nov): a
 * candidate with an unresolved dependency — any blocker not done/cancelled —
 * is NOT started (startableTasks, both the own and the unassigned pickup);
 * it stays `pending` with its visible wait (the semáforo + "Espera a" the
 * reads carry) and a later cycle picks it up once the blocker releases
 * (set-state/toggle-complete run the dependents' cycles; the 60 s safety net
 * is the backstop, so the release-to-start lag stays ≤ 1 min). In-flight work
 * is never interrupted: stuck re-wakes and orphaned working starts are not
 * gated — only new starts are.
 *
 * One-working-per-runner (Pablo, 2026-10-30 — TODOAP-REQ-28): `working` means
 * "someone is on it NOW or is about to resume it", never "someone was on it at
 * some point". When the cycle runs, the working candidates beyond the free
 * slots (stuck + orphaned, in queue order) are demoted to `pending` — the
 * agent resumes the first one and the rest go back to the queue, so at most
 * `slots` working tasks per agent exist, each with a live turn behind it. The
 * demotion is a plain state write that keeps the day, position, conversation,
 * input/output and log (the task is re-picked by the normal flow). A candidate
 * whose turn is running is never a candidate (it holds a slot), and a task
 * whose channel is gone keeps its `channelId` (the next start reuses it).
 * The periodic cycle also sweeps idle working tasks (TODOAP-REQ-38): a task
 * `working` with no live turn whose node was last updated more than
 * `idleTimeoutMs` ago (default 5 min) goes back to `pending` — `working`
 * means someone is on it right now, and a task nobody is on is `pending`
 * whatever its progress.
 *
 * Archived tasks are outside the autoplay (TODOAP-REQ-37): a task that is
 * archived, or sits under an archived group or project, is never started,
 * re-woken, reviewed, demoted or swept.
 *
 * Global play/pause (Pablo, 2026-10-30 — TODOAP-REQ-30): two levels, kept
 * apart on purpose. The workspace's autoplay is globally `playing` (default,
 * no doc) or `paused` (todo_autoplay_state); each runner keeps its own
 * `playEnabled` (config) and `slots`. A runner only works iff
 * global=playing ∧ runner=playEnabled ∧ slots≥1. The global pause stops
 * every scheduler path (cycle, periodic safety net, unassigned pickup) but
 * never interrupts running turns; the global play starts ONLY the enabled
 * runners — a disabled runner is excluded from the global control, which is
 * the whole point of separating config from play/pause.
 */

import type { AgentRunnerRegistry } from './agent-runner';
import type { Db, Document } from 'mongodb';
// The capability registry before todo.ts: todo.ts imports from the registry,
// and the registry reads todoCapability at load time, so loading todo.ts first
// would hand the registry an uninitialised capability.
import '../mca-actions';
import { McaActionError } from '../mca-actions/errors';
import {
  TASK_KINDS_FILTER,
  nodeSummary,
  startableTasks,
  writeNode,
  writeStateTransition,
  type NodeState,
  type TodoNode,
} from '../mca-actions/todo';
import { SYSTEM_ACTOR } from '../mca-actions/todo-log';
import { actorFromLogActor, emitTaskBlocked, emitTaskStarted, emitTaskStateChanged } from './todo-event-emitters';
import { getMcaActionDeps } from '../mca-actions';
import { COLLECTIONS, collection, ensureIndexesFor } from '../db';
import type { AgentUsageTriggerKind, TodoAutoplayState } from '../types/database';
import type { ChannelManager } from './channel-manager';
import { getChannelWorkerRegistry } from './channel-worker-host';
import type { PubSubService } from './pubsub-service';
import type { TodoChangeNotifier } from './todo-change-notifier';
import {
  setGlobalPlay,
  broadcastToMembers,
  broadcastNodeChanged,
  upsertRunner,
  emitRunnerChanged,
  setAgentSlots,
  setAgentPlay,
  setAgentScope,
  removeRelationship,
  _demoteToPending,
  _blockStuckTask,
  _startForRunner,
  _ownerOf,
  _claimUnassigned,
  startTask,
  startTaskOnce,
  _blockStartFailedTask,
  deliverReply,
  type ReplyNotice,
} from './todo-autoplay/write';
import {
  startReviewRound,
  startReviewRoundOnce,
  _reviewForRunner,
  _blockReviewStartFailedTask,
  _cleanupZombieReviews,
} from './todo-autoplay/review';
import {
  scheduleAllEnabled,
  stopGlobal,
  scheduleUnassignedPickers,
  scheduleAgentTasks,
  _enterCycle,
  _countActiveWith,
  _reviewingNodeIds,
  _scheduleAgentTasksInternal,
  _unassignedEligible,
  _rewakeTask,
  startPeriodicScheduler,
  stopPeriodicScheduler,
  _runPeriodicScheduleForTest,
  _runPeriodicSchedule,
  _sweepIdleWorkingTasks,
  _cleanupZombieTasks,
} from './todo-autoplay/schedule';
import {
  _withoutArchived,
  countActive,
  countReviewing,
  getGlobalPlay,
  getRunner,
  listRunners,
  pathOf,
  runningCount,
  scopeGroup,
  scopeOf,
  toView,
} from './todo-autoplay/read';
import {
  UNPLANNED,
  agentTasks,
  byQueueHead,
  byQueueOrder,
  byTreeOrder,
  exhaustedReason,
  plannedUpTo,
  reviewStartFailedReason,
  reviewedBy,
  startErrorText,
  startFailedReason,
  todoToday,
  unassignedTasks,
} from './todo-autoplay/policy';
import {
  buildTodoInitialMessage,
  buildTodoReviewMessage,
  buildTodoReviewRoundMessage,
  buildTodoRewakeMessage,
} from './todo-autoplay/messages';

export {
  buildTodoInitialMessage,
  buildTodoReviewMessage,
  buildTodoReviewRoundMessage,
  buildTodoRewakeMessage,
};
export type { TodoInitialMessageContext } from './todo-autoplay/messages';

export {
  exhaustedReason,
  reviewStartFailedReason,
  startFailedReason,
  todoToday,
} from './todo-autoplay/policy';

/**
 * Unified system sender for the platform-generated message that starts a task
 * (autoplay). The `role` stays 'user' (the LLM protocol
 * role); `sender` is the display identity.
 */
export const SYSTEM_SENDER = { type: 'system' as const, id: 'teros', name: 'Teros' };

/**
 * Callback to send a message to an agent and trigger a response (the
 * canonical AgentWakeUpCallback of event-handler.ts, which is what is wired).
 */
export type TodoWakeUpCallback = (
  channelId: string,
  agentId: string,
  text: string,
  triggerKind?: AgentUsageTriggerKind,
) => Promise<void>;

/** A runner as stored in `todo_autoplay_runners`. */
export interface TodoAutoplayRunner {
  workspaceId: string;
  agentId: string;
  slots: number;
  playEnabled: boolean;
  /** Scope group of the unassigned pickup; null/absent = whole tree (TODOAP-REQ-22). */
  scopeNodeId?: string | null;
  /** Pick up unassigned eligible tasks under the scope; absent = false (TODOAP-REQ-22). */
  pickUnassigned?: boolean;
  /**
   * Also pick up tasks with no planned day. Required: written on every new
   * runner and backfilled on the older ones by migration
   * 20261126_003_runner_pick_unplanned.
   * @spec TODOAP-REQ-33
   */
  pickUnplanned: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** A runner as get-autoplay and the runner actions answer it (TODOAP-REQ-2). */
export interface TodoRunnerView {
  agentId: string;
  name: string;
  avatarUrl: string | null;
  slots: number;
  playEnabled: boolean;
  activeSlots: number;
  /** @spec TODOAP-REQ-22 — the scope group, null = whole tree. */
  scopeNodeId: string | null;
  /** @spec TODOAP-REQ-22 — ancestor titles up to and including the scope group, joined by ` › `; null = whole tree (or scope missing). */
  scopePath: string | null;
  /** @spec TODOAP-REQ-22 */
  pickUnassigned: boolean;
  /** @spec TODOAP-REQ-22 — the scope group no longer exists (deleted or turned into a task). */
  scopeMissing: boolean;
  /** @spec TODOAP-REQ-33 — the runner also picks up tasks with no planned day. */
  pickUnplanned: boolean;
}

// ============================================================================
// TODO AUTOPLAY SERVICE
// ============================================================================

/** @spec TODOAP-REQ-18 */
export class TodoAutoplayService {
  db: Db;
  pubSubService: PubSubService;
  channelManager: ChannelManager;
  wakeUpCallback: TodoWakeUpCallback | null = null;
  readonly autoWakeCap: number;
  /** How long a `working` task with no live turn may stay idle before the sweep demotes it (TODOAP-REQ-38). */
  readonly idleTimeoutMs: number;
  /** Consecutive failed starts before a task is blocked instead of rolled back (TODOAP-REQ-32). */
  readonly startFailCap: number;

  // Periodic scheduler state
  schedulerInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    db: Db,
    pubSubService: PubSubService,
    channelManager: ChannelManager,
    autoWakeCap = 5,
    idleTimeoutMs = 5 * 60 * 1000,
    startFailCap = 2,
  ) {
    this.db = db;
    this.pubSubService = pubSubService;
    this.channelManager = channelManager;
    this.autoWakeCap = autoWakeCap;
    this.idleTimeoutMs = idleTimeoutMs;
    this.startFailCap = startFailCap;
  }

  /** Wire the wake-up callback after construction (lazy init pattern). */
  setWakeUpCallback(cb: TodoWakeUpCallback): void {
    this.wakeUpCallback = cb;
  }

  /**
   * When set, a node write is announced by this notifier and not by a
   * private fan-out. Unit tests that stub pubsub leave it unset.
   */
  changeNotifier: TodoChangeNotifier | null = null;
  setChangeNotifier(notifier: TodoChangeNotifier | null): void {
    this.changeNotifier = notifier;
  }
  /** External agent runners (CCR-REQ-10). Claude Code is the first one registered. */
  agentRunners: AgentRunnerRegistry | null = null;
  /** @spec CCR-REQ-10 */
  setAgentRunners(registry: AgentRunnerRegistry): void {
    this.agentRunners = registry;
  }

  runners() {
    return collection<TodoAutoplayRunner>(this.db, COLLECTIONS.todoAutoplayRunners);
  }

  nodes() {
    return collection<TodoNode>(this.db, COLLECTIONS.todoNodes);
  }

  state() {
    return collection<TodoAutoplayState>(this.db, COLLECTIONS.todoAutoplayState);
  }

  // ==========================================================================
  // GLOBAL PLAY/PAUSE (TODOAP-REQ-30)
  // ==========================================================================

  async getGlobalPlay(workspaceId: string): Promise<boolean> {
    return getGlobalPlay(this, workspaceId);
  }

  async setGlobalPlay(workspaceId: string, playing: boolean): Promise<boolean> {
    return setGlobalPlay(this, workspaceId, playing);
  }

  async scheduleAllEnabled(workspaceId: string): Promise<void> {
    return scheduleAllEnabled(this, workspaceId);
  }

  async stopGlobal(workspaceId: string): Promise<number> {
    return stopGlobal(this, workspaceId);
  }

  async runningCount(workspaceId: string): Promise<number> {
    return runningCount(this, workspaceId);
  }

  // ==========================================================================
  // BROADCASTS (every member of the workspace)
  // ==========================================================================

  async broadcastToMembers(workspaceId: string, payload: Record<string, unknown>): Promise<void> {
    return broadcastToMembers(this, workspaceId, payload);
  }

  async broadcastNodeChanged(workspaceId: string, node: TodoNode, action: string): Promise<void> {
    return broadcastNodeChanged(this, workspaceId, node, action);
  }

  // ==========================================================================
  // ARCHIVED TASKS (TODOAP-REQ-37)
  // ==========================================================================

  async _withoutArchived<N extends Pick<TodoNode, 'nodeId' | 'parentId' | 'archived'>>(
    workspaceId: string,
    found: N[],
  ): Promise<N[]> {
    return _withoutArchived(this, workspaceId, found);
  }

  // ==========================================================================
  // RUNNERS (TODOAP-REQ-1, TODOAP-REQ-2)
  // ==========================================================================

  async getRunner(workspaceId: string, agentId: string): Promise<TodoAutoplayRunner | null> {
    return getRunner(this, workspaceId, agentId);
  }

  async upsertRunner(
    workspaceId: string,
    agentId: string,
    update: Partial<Pick<TodoAutoplayRunner, 'slots' | 'playEnabled' | 'scopeNodeId' | 'pickUnassigned' | 'pickUnplanned'>>,
  ): Promise<TodoAutoplayRunner> {
    return upsertRunner(this, workspaceId, agentId, update);
  }

  async countActive(workspaceId: string, agentId: string): Promise<number> {
    return countActive(this, workspaceId, agentId);
  }

  async countReviewing(workspaceId: string, agentId: string): Promise<number> {
    return countReviewing(this, workspaceId, agentId);
  }

  async toView(rel: TodoAutoplayRunner): Promise<TodoRunnerView> {
    return toView(this, rel);
  }

  async scopeOf(
    rel: TodoAutoplayRunner,
  ): Promise<Pick<TodoRunnerView, 'scopeNodeId' | 'scopePath' | 'pickUnassigned' | 'scopeMissing'>> {
    return scopeOf(this, rel);
  }

  async scopeGroup(workspaceId: string, nodeId: string): Promise<TodoNode | null> {
    return scopeGroup(this, workspaceId, nodeId);
  }

  async listRunners(workspaceId: string): Promise<TodoRunnerView[]> {
    return listRunners(this, workspaceId);
  }

  async emitRunnerChanged(workspaceId: string, view: TodoRunnerView, removed = false): Promise<void> {
    return emitRunnerChanged(this, workspaceId, view, removed);
  }

  async setAgentSlots(workspaceId: string, agentId: string, slots: number): Promise<TodoRunnerView> {
    return setAgentSlots(this, workspaceId, agentId, slots);
  }

  async setAgentPlay(workspaceId: string, agentId: string, enabled: boolean): Promise<TodoRunnerView> {
    return setAgentPlay(this, workspaceId, agentId, enabled);
  }

  async setAgentScope(
    workspaceId: string,
    agentId: string,
    scopeNodeId: string | null,
    pickUnassigned: boolean,
    pickUnplanned?: boolean,
  ): Promise<TodoRunnerView> {
    return setAgentScope(this, workspaceId, agentId, scopeNodeId, pickUnassigned, pickUnplanned);
  }

  async scheduleUnassignedPickers(workspaceId: string): Promise<void> {
    return scheduleUnassignedPickers(this, workspaceId);
  }

  async removeRelationship(workspaceId: string, agentId: string): Promise<void> {
    return removeRelationship(this, workspaceId, agentId);
  }

  // ==========================================================================
  // CORE SCHEDULING (TODOAP-REQ-3, TODOAP-REQ-18)
  // ==========================================================================

  async scheduleAgentTasks(workspaceId: string, agentId: string): Promise<void> {
    return scheduleAgentTasks(this, workspaceId, agentId);
  }

  readonly cycleTurns = new Map<string, Promise<void>>();
  readonly cyclePicks = new Map<string, Set<{ ids: string[]; anon: number }>>();

  _enterCycle(workspaceId: string, agentId: string) {
    return _enterCycle(this, workspaceId, agentId);
  }

  async _countActiveWith(
    workspaceId: string,
    agentId: string,
    others: { ids: Set<string>; anon: number },
  ): Promise<number> {
    return _countActiveWith(this, workspaceId, agentId, others);
  }

  async _reviewingNodeIds(workspaceId: string, agentId: string): Promise<string[]> {
    return _reviewingNodeIds(this, workspaceId, agentId);
  }

  async _scheduleAgentTasksInternal(
    workspaceId: string,
    agentId: string,
    cycle: ReturnType<TodoAutoplayService['_enterCycle']>,
    others: { ids: Set<string>; anon: number },
  ): Promise<void> {
    return _scheduleAgentTasksInternal(this, workspaceId, agentId, cycle, others);
  }

  async _unassignedEligible(
    workspaceId: string,
    scopeNodeId: string | null,
    today: string,
    pickUnplanned: boolean,
  ): Promise<TodoNode[]> {
    return _unassignedEligible(this, workspaceId, scopeNodeId, today, pickUnplanned);
  }

  // ==========================================================================
  // RE-WAKE AND THE AUTO-WAKE CAP (TODOAP-REQ-7)
  // ==========================================================================

  async _rewakeTask(workspaceId: string, node: TodoNode, agentId: string): Promise<void> {
    return _rewakeTask(this, workspaceId, node, agentId);
  }

  async _blockStuckTask(workspaceId: string, node: TodoNode): Promise<void> {
    return _blockStuckTask(this, workspaceId, node);
  }

  async _demoteToPending(workspaceId: string, node: TodoNode): Promise<void> {
    return _demoteToPending(this, workspaceId, node);
  }

  // ==========================================================================
  // STARTING A TASK (TODOAP-REQ-5, TODOAP-NFR-2)
  // ==========================================================================

  async _startForRunner(workspaceId: string, node: TodoNode, claimFor?: string): Promise<boolean> {
    return _startForRunner(this, workspaceId, node, claimFor);
  }

  async _ownerOf(workspaceId: string): Promise<string | null> {
    return _ownerOf(this, workspaceId);
  }

  async _reviewForRunner(workspaceId: string, node: TodoNode, agentId: string): Promise<void> {
    return _reviewForRunner(this, workspaceId, node, agentId);
  }

  async startReviewRound(
    workspaceId: string,
    node: TodoNode,
    agentId: string,
    billingUserId: string,
  ): Promise<TodoNode | null> {
    return startReviewRound(this, workspaceId, node, agentId, billingUserId);
  }

  async startReviewRoundOnce(
    workspaceId: string,
    node: TodoNode,
    agentId: string,
    billingUserId: string,
  ): Promise<TodoNode | null> {
    return startReviewRoundOnce(this, workspaceId, node, agentId, billingUserId);
  }

  async _claimUnassigned(workspaceId: string, node: TodoNode, agentId: string): Promise<TodoNode | null> {
    return _claimUnassigned(this, workspaceId, node, agentId);
  }

  async startTask(workspaceId: string, node: TodoNode, billingUserId: string): Promise<TodoNode | null> {
    return startTask(this, workspaceId, node, billingUserId);
  }

  readonly starting = new Set<string>();

  async startTaskOnce(workspaceId: string, node: TodoNode, billingUserId: string): Promise<TodoNode | null> {
    return startTaskOnce(this, workspaceId, node, billingUserId);
  }

  async _blockStartFailedTask(workspaceId: string, node: TodoNode, error: string): Promise<void> {
    return _blockStartFailedTask(this, workspaceId, node, error);
  }

  async _blockReviewStartFailedTask(workspaceId: string, node: TodoNode, reviewerName: string): Promise<void> {
    return _blockReviewStartFailedTask(this, workspaceId, node, reviewerName);
  }

  async pathOf(workspaceId: string, node: TodoNode): Promise<string[]> {
    return pathOf(this, workspaceId, node);
  }

  // ==========================================================================
  // REPLY TO A BLOCKED TASK (TODOAP-REQ-36)
  // ==========================================================================

  async deliverReply(
    channelId: string,
    userId: string,
    text: string,
    task?: { workspaceId: string; nodeId: string; agentId: string | null },
    notice?: ReplyNotice,
  ): Promise<void> {
    return deliverReply(this, channelId, userId, text, task, notice);
  }

  // ==========================================================================
  // PERIODIC SCHEDULER (60 s safety net)
  // ==========================================================================

  startPeriodicScheduler(): void {
    return startPeriodicScheduler(this);
  }

  stopPeriodicScheduler(): void {
    return stopPeriodicScheduler(this);
  }

  async _runPeriodicScheduleForTest(): Promise<void> {
    return _runPeriodicScheduleForTest(this);
  }

  async _runPeriodicSchedule(): Promise<void> {
    return _runPeriodicSchedule(this);
  }

  // ==========================================================================
  // IDLE WORKING SWEEP (TODOAP-REQ-38)
  // ==========================================================================

  async _sweepIdleWorkingTasks(): Promise<void> {
    return _sweepIdleWorkingTasks(this);
  }

  // ==========================================================================
  // ZOMBIE RUNNING FLAGS (TODOAP-REQ-8)
  // ==========================================================================

  async _cleanupZombieTasks(): Promise<void> {
    return _cleanupZombieTasks(this);
  }

  async _cleanupZombieReviews(): Promise<void> {
    return _cleanupZombieReviews(this);
  }

  // ==========================================================================
  // INDEXES
  // ==========================================================================

  async ensureIndexes(): Promise<void> {
    // Declared in src/db/indexes.ts (GOV-4); boot applies the whole registry.
    await ensureIndexesFor(this.db, [
      COLLECTIONS.todoAutoplayRunners,
      COLLECTIONS.todoAutoplayState,
      COLLECTIONS.todoNodes,
    ]);
  }
}
