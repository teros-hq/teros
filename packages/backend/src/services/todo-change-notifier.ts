/**
 * One announcement for a todo node write.
 *
 * The window tool path, the agent tool path, and autoplay all call `emit`.
 * They do not pick an audience or a payload of their own.
 *
 * The emit is one `AppEvent` (`todo.node_changed`) on the `AppEventBus`.
 * Today's bus is `MCAEventSubscriptionService` behind `appEventBusFromMca`,
 * the same dispatch an MCA container's emit-event uses. One delivery of that
 * envelope goes to the workspace's open sessions, which is what the Tasks
 * window already refreshes on. An Agent App publishes the same `AppEvent`.
 *
 * @spec TODOCN-REQ-1
 */

import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../db';
import type { AppEventBus } from './app-event';

/** Bus topic of a todo node write. */
export const TODO_NODE_CHANGE_TOPIC = 'todo.node_changed';

/** The todo-list app id stamped on the envelope, as emit-event stamps `appId`. */
export const TODO_CHANGE_APP_ID = 'mca.teros.todo-list';

/**
 * Node writes. Reads, collapse, shares, subscriptions, and runner-only
 * actions are not in this set.
 *
 * @spec TODOCN-REQ-2
 */
const TODO_NODE_WRITES = new Set([
  'add-node',
  'update-node',
  'toggle-complete',
  'delete-node',
  'move-node',
  'add-log-entry',
  'set-state',
  'set-kind',
  'set-progress',
  'set-input',
  'set-output',
  'toggle-instruction-item',
  'plan-node',
  'assign-node',
  'set-archived',
  'archive-finished',
  'set-reviewer',
  'add-dependency',
  'remove-dependency',
]);

/** @spec TODOCN-REQ-2 */
export function isTodoNodeWrite(action: string): boolean {
  return TODO_NODE_WRITES.has(action);
}

/**
 * Bare action of a flattened tool name (`todo-list_add-node` → `add-node`).
 * The first underscore is the app/action cut, which is what the agent path
 * already used.
 *
 * @spec TODOCN-REQ-1
 */
export function todoActionName(toolName: string): string {
  return toolName.replace(/^.*?_/, '');
}

/** @deprecated Use `AppEventBus`. Kept so existing imports still typecheck. */
export type TodoChangeBus = AppEventBus;

export interface TodoChangeFanout {
  broadcastToTopic(topic: string, event: Record<string, unknown>): void;
}

export interface TodoNodeChange {
  workspaceId: string;
  action: string;
  nodeId?: string;
  parentId?: string | null;
  node?: Record<string, unknown> | null;
  /** Set by the agent path so a listener can still see the flattened tool name. */
  toolName?: string;
}

/**
 * Owner plus every active member. A pending invitation is not a member.
 * Same set the autoplay broadcast already used.
 */
async function workspaceRecipients(db: Db, workspaceId: string): Promise<string[]> {
  const ws = await collection(db, COLLECTIONS.workspaces).findOne(
    { workspaceId },
    { projection: { ownerId: 1 } },
  );
  const members = await collection(db, COLLECTIONS.workspaceMembers)
    .find({ workspaceId, status: { $ne: 'pending' } }, { projection: { userId: 1 } })
    .toArray();
  const userIds = new Set<string>();
  if (typeof ws?.ownerId === 'string' && ws.ownerId !== '') userIds.add(ws.ownerId);
  for (const member of members) {
    if (typeof member.userId === 'string' && member.userId !== '') userIds.add(member.userId);
  }
  return [...userIds];
}

export class TodoChangeNotifier {
  constructor(
    private readonly db: Db,
    private readonly fanout: TodoChangeFanout,
    private readonly bus: AppEventBus,
  ) {}

  /**
   * One write. One bus dispatch. One frame per workspace recipient.
   *
   * @spec TODOCN-REQ-3
   * @spec TODOCN-REQ-5
   */
  async emit(change: TodoNodeChange): Promise<void> {
    const occurredAt = new Date().toISOString();
    const envelope: Record<string, unknown> = {
      workspaceId: change.workspaceId,
      appId: TODO_CHANGE_APP_ID,
      occurredAt,
      eventType: TODO_NODE_CHANGE_TOPIC,
      action: change.action,
      ...(change.nodeId ? { nodeId: change.nodeId } : {}),
      ...(change.parentId !== undefined ? { parentId: change.parentId } : {}),
      ...(change.node ? { node: change.node } : {}),
      ...(change.toolName ? { toolName: change.toolName } : {}),
    };
    await this.bus.dispatch({ topic: TODO_NODE_CHANGE_TOPIC, payload: envelope });
    const frame = { type: 'todo_node_changed', ...envelope };
    for (const userId of await workspaceRecipients(this.db, change.workspaceId)) {
      this.fanout.broadcastToTopic(`todo:${userId}`, frame);
    }
  }
}

let wired: TodoChangeNotifier | null = null;

/**
 * Process-wide notifier, set once at bootstrap.
 * @spec TODOCN-REQ-1
 */
export function setTodoChangeNotifier(notifier: TodoChangeNotifier | null): void {
  wired = notifier;
}

/** @spec TODOCN-REQ-1 */
export function getTodoChangeNotifier(): TodoChangeNotifier | null {
  return wired;
}
