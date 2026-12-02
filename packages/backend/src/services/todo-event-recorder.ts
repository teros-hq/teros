/**
 * TodoEventRecorder — records the events and the daily statistics of the
 * tasks of the tree (docs/specs/tasks/20261126_unified-task-tree.md,
 * UTT-REQ-14).
 *
 * The board recorded one document per event in `board_events` and one per
 * board and day in `board_daily_stats` (BoardEventService). Tasks now live in
 * the tree, so the same records are written for tree tasks, in the same two
 * collections (spec note 2), keyed by workspace and — when the task has one —
 * by project: the node id of its nearest ancestor of kind project. A board
 * project keeps its id as a node id, so its history continues in the same
 * documents.
 *
 * Every to-do event passes through the one `emit` of todo-event-emitters,
 * which hands it here (setTodoEventRecorder). An event is recorded when the
 * board recorded its equivalent (EVENT_MAP below); events without one
 * (planned day, reparenting, the global play/pause) are not. Only tasks are
 * recorded: an event about a group or a project node is skipped.
 *
 * Recording is fire-and-forget for the mutation that produced the event:
 * `record` never throws.
 */

import { generateId } from '@teros/core';
import type { Collection, Db } from 'mongodb';
import { COLLECTIONS, collection } from '../db';
import { isMongoDuplicateKey } from '../lib/mongo-errors';
// The capability registry before todo.ts (see todo-autoplay-service.ts).
import '../mca-actions';
import { projectOfNode, type TodoNode } from '../mca-actions/todo';
import type { BoardEventCategory, BoardEventDetails, TodoEventType } from '../types/database';
import type { TodoEventPayload } from './todo-subscription-service';

/**
 * An event of a task of the tree, as stored in `board_events`: the board's
 * event document without a board, keyed by workspace and project.
 * @spec UTT-REQ-14
 */
export interface TreeTaskEvent {
  /** Unique event id, e.g. "bevt_xxx". */
  eventId: string;
  workspaceId: string;
  /** Node id of the task's project; null when the task is in no project. */
  projectId: string | null;
  /** Node id of the task; null for workspace-level events (runner changes). */
  taskId: string | null;
  /** The task's title at the time of the event. */
  taskTitle: string | null;
  eventType: BoardEventCategory;
  /** agentId, userId or 'system'. */
  actor: string;
  /** ISO 8601. */
  timestamp: string;
  details?: BoardEventDetails;
}

/**
 * The statistics of one day of a project of the tree (or, with a null
 * `projectId`, of the workspace's tasks that are in no project), as stored in
 * `board_daily_stats`: one document per workspace, project and UTC day.
 * @spec UTT-REQ-14
 */
export interface TreeDailyStats {
  statsId: string;
  workspaceId: string;
  projectId: string | null;
  /** UTC calendar day, YYYY-MM-DD. */
  date: string;
  columnCounts: Record<string, number>;
  tasksCreated: number;
  tasksMoved: number;
  tasksCompleted: number;
  tasksBlocked: number;
  tasksArchived: number;
  tasksStarted: number;
  progressNotesPosted: number;
  dependenciesAdded: number;
  dependenciesRemoved: number;
  activeAgents: string[];
  assignmentsMade: number;
  unassignmentsMade: number;
  recentEventIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** The counters of a daily statistics document. */
type StatsCounter =
  | 'tasksCreated'
  | 'tasksMoved'
  | 'tasksCompleted'
  | 'tasksBlocked'
  | 'tasksArchived'
  | 'tasksStarted'
  | 'progressNotesPosted'
  | 'dependenciesAdded'
  | 'dependenciesRemoved'
  | 'assignmentsMade'
  | 'unassignmentsMade';

const STATS_COUNTERS: StatsCounter[] = [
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
];

/** Up to this many most recent event ids are kept on a statistics document (as the board did). */
const MAX_RECENT_EVENTS = 20;

interface Recorded {
  eventType: BoardEventCategory;
  details?: BoardEventDetails;
  /** The counters this event raises on the day's statistics. */
  counters: StatsCounter[];
}

/**
 * The board event a to-do event is recorded as, with the statistics it
 * raises; null when the board recorded nothing of the kind. A state change is
 * the board's column move (`tasksMoved`), with the board's own categories for
 * started / completed / blocked / cancelled.
 * @spec UTT-REQ-14
 */
export function recordedEventOf(eventType: TodoEventType, payload: TodoEventPayload): Recorded | null {
  const move = { fromStatus: payload.fromState, toStatus: payload.state };
  switch (eventType) {
    case 'task_created':
      return { eventType: 'task.created', counters: ['tasksCreated'] };
    case 'task_started':
      return {
        eventType: 'task.started',
        details: { ...move, ...(payload.channelId ? { channelId: payload.channelId } : {}) },
        counters: ['tasksMoved', 'tasksStarted'],
      };
    case 'task_completed':
      // `done` completes the task; `review` is a move like any other.
      return payload.state === 'done'
        ? { eventType: 'task.completed', details: move, counters: ['tasksMoved', 'tasksCompleted'] }
        : { eventType: 'task.moved', details: move, counters: ['tasksMoved'] };
    case 'task_blocked':
      return {
        eventType: 'task.blocked',
        details: { ...move, ...(payload.reason ? { note: payload.reason } : {}) },
        counters: ['tasksMoved', 'tasksBlocked'],
      };
    case 'task_state_changed':
      return payload.state === 'cancelled'
        ? { eventType: 'task.cancelled', details: move, counters: ['tasksMoved'] }
        : { eventType: 'task.moved', details: move, counters: ['tasksMoved'] };
    case 'task_assigned':
      return {
        eventType: 'task.assigned',
        details: { assignedAgentId: payload.assigneeId, assigneeKind: payload.assigneeKind },
        counters: ['assignmentsMade'],
      };
    case 'task_unassigned':
      return { eventType: 'task.unassigned', counters: ['unassignmentsMade'] };
    case 'task_progress':
      return {
        eventType: 'task.progress_note',
        details: {
          ...(payload.noteText !== undefined ? { note: payload.noteText } : {}),
          ...(payload.progress !== undefined ? { progress: payload.progress } : {}),
        },
        counters: ['progressNotesPosted'],
      };
    case 'task_output_delivered':
      return { eventType: 'task.updated', details: { field: 'output' }, counters: [] };
    case 'task_updated': {
      const fields = Array.isArray(payload.fields) ? (payload.fields as string[]) : [];
      if (fields.includes('archived')) {
        return payload.archived === true
          ? { eventType: 'task.archived', details: { fromStatus: 'active', toStatus: 'archived' }, counters: ['tasksArchived'] }
          : { eventType: 'task.unarchived', details: { fromStatus: 'archived', toStatus: 'active' }, counters: [] };
      }
      return { eventType: 'task.updated', details: { fields }, counters: [] };
    }
    case 'task_deleted':
      return { eventType: 'task.deleted', counters: [] };
    case 'dependency_added':
      return {
        eventType: 'task.dependency_added',
        details: { dependsOnTaskId: payload.blockerNodeId },
        counters: ['dependenciesAdded'],
      };
    case 'dependency_removed':
      return {
        eventType: 'task.dependency_removed',
        details: { dependsOnTaskId: payload.blockerNodeId },
        counters: ['dependenciesRemoved'],
      };
    case 'agent_play_changed':
      return {
        eventType: 'board.agent_play_changed',
        details: { agentId: payload.agentId, playEnabled: payload.playEnabled },
        counters: [],
      };
    case 'agent_slots_changed':
      return {
        eventType: 'board.agent_slots_changed',
        details: { agentId: payload.agentId, slots: payload.slots },
        counters: [],
      };
    // No board equivalent: the planned day, reparenting, the global play/pause.
    case 'task_planned':
    case 'task_moved':
    case 'global_play_changed':
      return null;
  }
}

let lastRecordedMs = 0;

function nextRecordedTimestamp(): string {
  const now = Date.now();
  lastRecordedMs = now > lastRecordedMs ? now : lastRecordedMs + 1;
  return new Date(lastRecordedMs).toISOString();
}

/** @spec UTT-REQ-14 */
export class TodoEventRecorder {
  private readonly events: Collection<TreeTaskEvent>;
  private readonly stats: Collection<TreeDailyStats>;
  private readonly nodes: Collection<TodoNode>;
  /** Records still being written (tests await `idle`). */
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly db: Db) {
    this.events = collection<TreeTaskEvent>(db, COLLECTIONS.boardEvents);
    this.stats = collection<TreeDailyStats>(db, COLLECTIONS.boardDailyStats);
    this.nodes = collection<TodoNode>(db, COLLECTIONS.todoNodes);
  }

  /**
   * Record one to-do event and raise the statistics of its day. Never throws:
   * a failed record is logged and the mutation that produced it is unaffected.
   * @spec UTT-REQ-14
   */
  record(workspaceId: string, eventType: TodoEventType, payload: TodoEventPayload): Promise<void> {
    const timestamp = nextRecordedTimestamp();
    const work = this.write(workspaceId, eventType, payload, timestamp).catch((err) => {
      console.error(`[TodoEventRecorder] recording todo.${eventType} failed:`, err);
    });
    this.pending.add(work);
    void work.then(() => this.pending.delete(work));
    return work;
  }

  /** Resolves when every record started so far has been written. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  private async write(
    workspaceId: string,
    eventType: TodoEventType,
    payload: TodoEventPayload,
    timestamp: string,
  ): Promise<void> {
    const recorded = recordedEventOf(eventType, payload);
    if (!recorded) return;

    let projectId: string | null = null;
    const nodeId = typeof payload.nodeId === 'string' && payload.nodeId !== '' ? payload.nodeId : null;
    if (nodeId !== null) {
      // The node as it is now; a deleted node is described by its event.
      const node = await this.nodes.findOne(
        { workspaceId, nodeId },
        { projection: { _id: 0, nodeId: 1, parentId: 1, kind: 1 } },
      );
      const kind = node ? node.kind : payload.kind;
      if (kind === 'group' || kind === 'project') return; // tasks only
      const parentId = node ? node.parentId : (payload.parentId as string | null | undefined);
      const project = await projectOfNode(this.db, workspaceId, { nodeId, parentId: parentId ?? null });
      projectId = project ? project.nodeId : null;
    }

    const event: TreeTaskEvent = {
      eventId: generateId('bevt'),
      workspaceId,
      projectId,
      taskId: nodeId,
      taskTitle: typeof payload.text === 'string' ? payload.text : null,
      eventType: recorded.eventType,
      actor: payload.actorAgentId ?? payload.actorUserId ?? 'system',
      timestamp,
      ...(recorded.details ? { details: recorded.details } : {}),
    };
    await this.events.insertOne(event);
    await this.raiseDailyStats(event, recorded.counters);
  }

  /**
   * Upsert the statistics document of the event's workspace, project and UTC
   * day: `$inc` the counters the event raises, add its actor to the active
   * agents and keep its id among the recent ones. A path is never both in
   * `$setOnInsert` and in another operator (Mongo rejects it).
   */
  private async raiseDailyStats(event: TreeTaskEvent, counters: StatsCounter[]): Promise<void> {
    const date = event.timestamp.slice(0, 10);
    const activeActor = event.actor !== 'system' && !event.actor.startsWith('system:');
    const setOnInsert: Record<string, unknown> = {
      statsId: generateId('bds'),
      workspaceId: event.workspaceId,
      projectId: event.projectId,
      date,
      columnCounts: {},
      createdAt: event.timestamp,
    };
    for (const counter of STATS_COUNTERS) {
      if (!counters.includes(counter)) setOnInsert[counter] = 0;
    }
    if (!activeActor) setOnInsert.activeAgents = [];
    const filter = { workspaceId: event.workspaceId, projectId: event.projectId, date };
    const update = {
      $setOnInsert: setOnInsert,
      $set: { updatedAt: event.timestamp },
      $push: { recentEventIds: { $each: [event.eventId], $slice: -MAX_RECENT_EVENTS } },
      ...(counters.length > 0 ? { $inc: Object.fromEntries(counters.map((c) => [c, 1])) } : {}),
      ...(activeActor ? { $addToSet: { activeAgents: event.actor } } : {}),
    };
    try {
      await this.stats.updateOne(filter, update, { upsert: true });
    } catch (err) {
      if (!isMongoDuplicateKey(err)) throw err;
      await this.stats.updateOne(filter, update, { upsert: true });
    }
  }
}
