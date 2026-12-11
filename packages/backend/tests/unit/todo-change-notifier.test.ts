/**
 * Todo change notifier (TODOCN). One emit, the MCA event bus, the window frame.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { MCAEventSubscriptionService } from '../../src/services/mca-event-subscription-service';
import {
  TODO_CHANGE_APP_ID,
  TODO_NODE_CHANGE_TOPIC,
  TodoChangeNotifier,
  isTodoNodeWrite,
  todoActionName,
} from '../../src/services/todo-change-notifier';
import { appEventBusFromMca } from '../../src/services/mca-app-event-bus';
const URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
const DB_NAME = `teros_todocn_${Date.now()}`;
const WS = 'ws_todocn';

let client: MongoClient;
let db: Db;

beforeAll(async () => {
  client = new MongoClient(URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  await db.collection('workspaces').deleteMany({});
  await db.collection('workspace_members').deleteMany({});
  await db.collection('subscriptions_channel').deleteMany({});
  await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: 'user_owner', status: 'active' });
  await db.collection('workspace_members').insertMany([
    { workspaceId: WS, userId: 'user_writer', role: 'write', status: 'active' },
    { workspaceId: WS, userId: 'user_reader', role: 'read', status: 'active' },
    { workspaceId: WS, userId: 'user_pending', role: 'write', status: 'pending' },
  ]);
});

describe('app event adapter', () => {
  it('[TODOCN-AC-5] the MCA service is an AppEventBus: topic and payload are forwarded unchanged', async () => {
    const seen: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    const bus = appEventBusFromMca({
      dispatch: async (event) => {
        seen.push(event);
      },
    });
    const event = { topic: 'todo.node_changed', payload: { workspaceId: WS, action: 'add-node' } };
    await bus.dispatch(event);
    expect(seen).toEqual([event]);
  });
});

describe('isTodoNodeWrite', () => {
  it('[TODOCN-AC-1] node writes emit; reads, collapse, and runner actions do not', () => {
    expect(isTodoNodeWrite('add-node')).toBe(true);
    expect(isTodoNodeWrite('set-reviewer')).toBe(true);
    expect(isTodoNodeWrite('add-dependency')).toBe(true);
    expect(isTodoNodeWrite('get-tree')).toBe(false);
    expect(isTodoNodeWrite('toggle-collapse')).toBe(false);
    expect(isTodoNodeWrite('set-agent-play')).toBe(false);
  });

  it('[TODOCN-AC-4] a name that is not a node write is not emitted', () => {
    expect(isTodoNodeWrite('get-node')).toBe(false);
    expect(isTodoNodeWrite('subscribe-to-todo')).toBe(false);
    expect(todoActionName('todo-list_set-state')).toBe('set-state');
    expect(isTodoNodeWrite(todoActionName('todo-list_get-tree'))).toBe(false);
  });
});

describe('TodoChangeNotifier.emit', () => {
  it('[TODOCN-AC-2] one emit dispatches once and reaches the owner and active members only', async () => {
    const dispatched: Array<{ topic: string; payload: Record<string, unknown> }> = [];
    const frames: Array<{ topic: string; event: Record<string, unknown> }> = [];
    const notifier = new TodoChangeNotifier(
      db,
      { broadcastToTopic: (topic, event) => frames.push({ topic, event }) },
      { dispatch: async (event) => { dispatched.push(event); } },
    );

    await notifier.emit({
      workspaceId: WS,
      action: 'set-state',
      nodeId: 'tn_1',
      parentId: null,
      node: { nodeId: 'tn_1', state: 'working' },
    });

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].topic).toBe(TODO_NODE_CHANGE_TOPIC);
    expect(dispatched[0].payload).toMatchObject({
      workspaceId: WS,
      appId: TODO_CHANGE_APP_ID,
      eventType: TODO_NODE_CHANGE_TOPIC,
      action: 'set-state',
      nodeId: 'tn_1',
      parentId: null,
    });
    expect(typeof dispatched[0].payload.occurredAt).toBe('string');

    const recipients = frames.map((f) => f.topic).sort();
    expect(recipients).toEqual(['todo:user_owner', 'todo:user_reader', 'todo:user_writer'].sort());
    expect(frames.every((f) => f.event.type === 'todo_node_changed')).toBe(true);
    expect(frames[0].event).toMatchObject({
      action: 'set-state',
      nodeId: 'tn_1',
      appId: TODO_CHANGE_APP_ID,
      eventType: TODO_NODE_CHANGE_TOPIC,
    });
    expect(frames.some((f) => f.topic === 'todo:user_pending')).toBe(false);
  });

  it('[TODOCN-AC-3] a subscriber receives a todo change the same way as another MCA event', async () => {
    const bus = new MCAEventSubscriptionService(db);
    const injected: Array<Record<string, unknown>> = [];
    bus.setEventInjector(async (event) => {
      injected.push(event as unknown as Record<string, unknown>);
      return { success: true };
    });
    bus.setCreateChannelFn(async () => ({ channelId: 'ch_unused' }));
    bus.setGetAgentUserIdFn(async () => 'user_owner');
    await bus.createChannelSubscription({
      topic: TODO_NODE_CHANGE_TOPIC,
      channelId: 'ch_todo',
      mode: 'notify',
    });
    await bus.createChannelSubscription({
      topic: 'gmail.email.received',
      channelId: 'ch_mail',
      mode: 'notify',
    });

    const notifier = new TodoChangeNotifier(db, { broadcastToTopic: () => {} }, bus);
    await notifier.emit({
      workspaceId: WS,
      action: 'add-node',
      nodeId: 'tn_new',
      parentId: null,
    });
    await bus.dispatch({
      topic: 'gmail.email.received',
      payload: {
        workspaceId: WS,
        appId: 'mca.google.gmail',
        occurredAt: '2026-12-07T00:00:00.000Z',
        from: 'a@b.c',
      },
    });

    expect(injected).toHaveLength(2);
    for (const event of injected) {
      const metadata = event.metadata as Record<string, unknown>;
      expect(metadata.source).toBe('mca_event_subscription');
      expect(typeof metadata.workspaceId).toBe('string');
      expect(typeof metadata.appId).toBe('string');
      expect(typeof metadata.occurredAt).toBe('string');
      expect(event.wakeUpAgent).toBe(false);
      expect(typeof event.channelId).toBe('string');
      expect(typeof event.message).toBe('string');
    }
    const todo = injected.find((e) => (e.metadata as Record<string, unknown>).eventType === TODO_NODE_CHANGE_TOPIC);
    const mail = injected.find((e) => (e.metadata as Record<string, unknown>).appId === 'mca.google.gmail');
    expect(todo?.channelId).toBe('ch_todo');
    expect((todo?.metadata as Record<string, unknown>).nodeId).toBe('tn_new');
    expect(mail?.channelId).toBe('ch_mail');
    expect((mail?.metadata as Record<string, unknown>).from).toBe('a@b.c');
  });
});
