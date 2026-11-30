/**
 * A review can be blocked, and comes back to review when unblocked
 * (docs/specs/tasks/20261126_autoplay-only.md, APO-REQ-8): `review → blocked`
 * by hand or by the system (two failed starts of the review conversation),
 * the task remembers it was blocked from review (`blockedFrom`), and
 * unblocking it returns it to review with a new round for its reviewer's
 * autoplay — while a task blocked from working keeps returning to working.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db), with the channel
 * manager, pub/sub and wake-up callback stubbed — the harness of
 * todo-review-conversation.test.ts.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { getMcaActionDeps, setMcaActionDeps, type McaActionCtx } from '../../src/mca-actions';
import { todoCapability } from '../../src/mca-actions/todo';
import blockedFromMigration from '../../src/migrations/20261126_008_blocked_from';
import { TodoAutoplayService, buildTodoReviewRoundMessage } from '../../src/services/todo-autoplay-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_todo_blocked_review_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_br_1';
const APP = 'app_br_1';
const OWNER = 'user_owner';
const ATLAS = 'agent_atlas'; // the executor
const BEA = 'agent_bea'; // the reviewer

const ctx: McaActionCtx = { mcaId: MCA_ID, appId: APP };

type Any = any;

let client: MongoClient;
let db: Db;
let svc: TodoAutoplayService;
let channelSeq = 0;
let failStarts = false;
let previousDeps: ReturnType<typeof getMcaActionDeps>;

const pubSub = { broadcastToTopic: mock((_topic: string, _payload: Any) => {}) };
const wake = mock(async (_channelId: string, _agentId: string, _text: string, _kind?: string) => {});
const todoSubs = {
  notifySubscribers: mock((_workspaceId: string, _event: Any) => {}),
  injectIntoChannel: mock((..._args: Any[]) => {}),
};
const channelManager = {
  createChannel: mock(async (_userId: string, agentId: string, _meta: Any, opts: Any): Promise<Any> => {
    if (failStarts) throw new Error('boom: no host');
    const channelId = `ch_new_${++channelSeq}`;
    await db.collection('channels').insertOne({ channelId, agentId, workspaceId: opts?.workspaceId, running: false });
    return { channelId };
  }),
  saveMessage: mock(async (_msg: Any) => {}),
  createMessageId: () => `msg_${Date.now()}_${Math.random()}`,
  getChannel: mock(async (channelId: string): Promise<Any> => db.collection('channels').findOne({ channelId })),
  getUserSender: mock(async (userId: string): Promise<Any> => ({ type: 'user', id: userId, name: `name ${userId}` })),
};

/** A task of ATLAS reviewed by BEA, with its work conversation, as every write leaves it. */
async function reviewedTask(nodeId: string, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  await db.collection('todo_nodes').insertOne({
    nodeId,
    parentId: null,
    workspaceId: WS,
    text: `Task ${nodeId}`,
    description: 'Write the October report',
    instructions: '- [ ] gather numbers',
    completed: false,
    collapsed: false,
    position: 0,
    log: [],
    createdAt: now,
    updatedAt: now,
    kind: 'task',
    state: 'working',
    blockedReason: null,
    blockedFrom: null,
    assignee: { kind: 'agent', id: ATLAS },
    assignedAt: 1,
    reviewer: { kind: 'agent', id: BEA },
    reviewedAt: 1,
    plannedFor: null,
    channelId: `ch_work_${nodeId}`,
    running: false,
    output: { format: 'markdown', markdown: 'The October report: revenue up 12 %.' },
    reviewChannelId: null,
    reviewPending: false,
    ...extra,
  });
  await db.collection('channels').insertOne({ channelId: `ch_work_${nodeId}`, agentId: ATLAS, workspaceId: WS, running: false });
}

async function raw(nodeId: string): Promise<Any> {
  return db.collection('todo_nodes').findOne({ nodeId }, { projection: { _id: 0 } });
}

async function runner(agentId: string, slots: number, playEnabled: boolean): Promise<void> {
  await db.collection('todo_autoplay_runners').insertOne({
    workspaceId: WS,
    agentId,
    slots,
    playEnabled,
    pickUnplanned: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function call(action: string, body: Record<string, unknown> = {}): Promise<Any> {
  return todoCapability.actions[action](ctx, db, body);
}

async function failure(action: string, body: Record<string, unknown>): Promise<Any> {
  try {
    await call(action, body);
  } catch (err) {
    return err;
  }
  throw new Error(`${action} did not fail`);
}

/** Let fire-and-forget scheduling settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

const logOf = async (nodeId: string): Promise<string[]> => (await raw(nodeId)).log.map((l: Any) => l.text);
const blockedEvents = () =>
  todoSubs.notifySubscribers.mock.calls.map((c) => c[1]).filter((e: Any) => e.eventType === 'task_blocked');

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
  previousDeps = getMcaActionDeps();
});

afterAll(async () => {
  setMcaActionDeps({
    todoAutoplay: previousDeps.todoAutoplay,
    todoSubscriptions: previousDeps.todoSubscriptions,
    claudeCodeRunner: previousDeps.claudeCodeRunner,
  });
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  for (const col of ['todo_nodes', 'todo_autoplay_runners', 'todo_autoplay_state', 'apps', 'channels', 'workspaces', 'workspace_members', 'agents']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('apps').insertOne({ appId: APP, mcaId: MCA_ID, ownerId: WS });
  await db.collection('workspaces').insertOne({ workspaceId: WS, ownerId: OWNER, status: 'active' });
  await db.collection('workspace_members').insertOne({ workspaceId: WS, userId: OWNER, role: 'owner' });
  await db.collection('agents').insertMany([
    { agentId: ATLAS, workspaceId: WS, name: 'Atlas' },
    { agentId: BEA, workspaceId: WS, name: 'Bea' },
  ]);
  failStarts = false;
  pubSub.broadcastToTopic.mockClear();
  wake.mockClear();
  todoSubs.notifySubscribers.mockClear();
  todoSubs.injectIntoChannel.mockClear();
  channelManager.createChannel.mockClear();
  channelManager.saveMessage.mockClear();
  svc = new TodoAutoplayService(db, pubSub as Any, channelManager as Any, 5);
  svc.setWakeUpCallback(wake);
  setMcaActionDeps({ todoAutoplay: svc, todoSubscriptions: todoSubs as Any, claudeCodeRunner: undefined });
});

describe('APO-REQ-8 — a review can be blocked', () => {
  it('[APO-AC-9] a task in review moves to blocked by hand: the reason is stored, it remembers review, the undelivered round ends', async () => {
    await reviewedTask('t_hand', { state: 'review', reviewPending: true });

    const res = await call('set-state', { nodeId: 't_hand', state: 'blocked', reason: 'Waiting for the pricing sheet' });
    expect(res.transition).toEqual({ from: 'review', to: 'blocked' });
    expect(res.node).toMatchObject({ state: 'blocked', blockedReason: 'Waiting for the pricing sheet', blockedFrom: 'review' });
    expect(await raw('t_hand')).toMatchObject({
      state: 'blocked',
      blockedReason: 'Waiting for the pricing sheet',
      blockedFrom: 'review',
      reviewPending: false,
    });
    expect(await logOf('t_hand')).toContain('review → blocked: Waiting for the pricing sheet');
    expect(blockedEvents().map((e: Any) => e.payload)).toEqual([
      expect.objectContaining({ nodeId: 't_hand', fromState: 'review', reason: 'Waiting for the pricing sheet' }),
    ]);
    // The detail offers the way back: to review, not to working.
    const got = await call('get-node', { nodeId: 't_hand' });
    expect(got.node.blockedFrom).toBe('review');
    expect(got.node.allowedTransitions).toEqual(['review', 'planning', 'cancelled']);
  });

  it('[APO-AC-9] two failed starts of its review conversation block the task with "The review could not be started with <reviewer>"', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_fail', { state: 'review', reviewPending: true });
    failStarts = true;

    await svc.scheduleAgentTasks(WS, BEA);
    expect(await raw('t_fail')).toMatchObject({ state: 'review', reviewPending: true, startFailCount: 1 });

    await svc.scheduleAgentTasks(WS, BEA);
    const node = await raw('t_fail');
    expect(node).toMatchObject({
      state: 'blocked',
      blockedReason: 'The review could not be started with Bea',
      blockedFrom: 'review',
      reviewPending: false,
      reviewChannelId: null,
      startFailCount: 0,
    });
    const log = await logOf('t_fail');
    expect(log).toContain('Autoplay: review start failed (attempt 1/2): boom: no host');
    expect(log).toContain('Autoplay: review start failed (attempt 2/2): boom: no host');
    expect(log[log.length - 1]).toBe('review → blocked: The review could not be started with Bea');
    expect(wake).not.toHaveBeenCalled();
    expect(blockedEvents().map((e: Any) => e.payload)).toEqual([
      expect.objectContaining({ nodeId: 't_fail', fromState: 'review', reason: 'The review could not be started with Bea' }),
    ]);
    const changed = pubSub.broadcastToTopic.mock.calls.filter((c) => c[1]?.type === 'todo_node_changed' && c[1]?.node?.state === 'blocked');
    expect(changed.length).toBeGreaterThan(0);

    // Blocked, it is no longer a review round: later cycles leave it alone.
    channelManager.createChannel.mockClear();
    await svc.scheduleAgentTasks(WS, BEA);
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect((await raw('t_fail')).state).toBe('blocked');
  });
});

describe('APO-REQ-8 — unblocking returns the task to the state it was blocked from', () => {
  it('[APO-AC-10] a task blocked from review is unblocked to review (not working): the reply is logged, the worker is not woken, and the reviewer\'s autoplay wakes the review conversation', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_back');
    await call('set-state', { nodeId: 't_back', state: 'review' });
    await settle();
    const reviewChannelId = (await raw('t_back')).reviewChannelId;
    expect(typeof reviewChannelId).toBe('string');
    await call('set-state', { nodeId: 't_back', state: 'blocked', reason: 'Waiting for the pricing sheet' });

    // Working is not the way back.
    const refused = await failure('set-state', { nodeId: 't_back', state: 'working', reply: 'Here it is', callerUserId: OWNER });
    expect(refused.code).toBe('INVALID_TRANSITION');
    expect((await raw('t_back')).state).toBe('blocked');

    wake.mockClear();
    channelManager.saveMessage.mockClear();
    channelManager.createChannel.mockClear();
    const res = await call('set-state', { nodeId: 't_back', state: 'review', reply: 'Here it is', callerUserId: OWNER });
    expect(res.transition).toEqual({ from: 'blocked', to: 'review' });
    await settle();

    const node = await raw('t_back');
    expect(node).toMatchObject({ state: 'review', blockedReason: null, blockedFrom: null, reviewPending: false, reviewChannelId });
    const log = await logOf('t_back');
    expect(log).toContain('Reply: Here it is');
    expect(log).toContain('blocked → review');
    // The worker is not woken and nothing lands in the work conversation.
    expect(wake.mock.calls.filter((c) => c[0] === 'ch_work_t_back')).toEqual([]);
    expect(channelManager.saveMessage.mock.calls.filter((c) => c[0].channelId === 'ch_work_t_back')).toEqual([]);
    // The reviewer's autoplay woke the same review conversation with a new round.
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect(log).toContain('Autoplay: review round sent to Bea');
    const round = channelManager.saveMessage.mock.calls.filter((c) => c[0].channelId === reviewChannelId);
    expect(round.length).toBe(1);
    expect(round[0][0].content.text).toBe(buildTodoReviewRoundMessage(node));
    expect(wake.mock.calls).toEqual([[reviewChannelId, BEA, round[0][0].content.text, 'autorun']]);
  });

  it('[APO-AC-10] unblocking a task blocked by failed review starts queues a new round: the reviewer\'s autoplay starts the review conversation', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_retry', { state: 'review', reviewPending: true });
    failStarts = true;
    await svc.scheduleAgentTasks(WS, BEA);
    await svc.scheduleAgentTasks(WS, BEA);
    expect((await raw('t_retry')).state).toBe('blocked');

    failStarts = false;
    channelManager.createChannel.mockClear();
    await call('set-state', { nodeId: 't_retry', state: 'review', reply: 'Bea is back', callerUserId: OWNER });
    await settle();

    expect(channelManager.createChannel).toHaveBeenCalledTimes(1);
    expect(channelManager.createChannel.mock.calls[0][1]).toBe(BEA);
    const node = await raw('t_retry');
    expect(node).toMatchObject({ state: 'review', blockedFrom: null, reviewPending: false });
    expect(typeof node.reviewChannelId).toBe('string');
    expect(await logOf('t_retry')).toContain('Autoplay: review started by Bea');
    expect(wake.mock.calls.map((c) => [c[0], c[1]])).toEqual([[node.reviewChannelId, BEA]]);
  });

  it('[APO-AC-10] a task blocked from working keeps returning to working (the reply goes to its conversation), and cannot be unblocked to review', async () => {
    await reviewedTask('t_work');
    await call('set-state', { nodeId: 't_work', state: 'blocked', reason: 'Which VAT rate?' });
    expect(await raw('t_work')).toMatchObject({ state: 'blocked', blockedFrom: 'working' });
    expect((await call('get-node', { nodeId: 't_work' })).node.allowedTransitions).toEqual(['working', 'planning', 'cancelled']);

    const refused = await failure('set-state', { nodeId: 't_work', state: 'review', reply: 'Use 21%', callerUserId: OWNER });
    expect(refused.code).toBe('INVALID_TRANSITION');

    const res = await call('set-state', { nodeId: 't_work', state: 'working', reply: 'Use 21%', callerUserId: OWNER });
    expect(res.transition).toEqual({ from: 'blocked', to: 'working' });
    expect(await raw('t_work')).toMatchObject({ state: 'working', blockedReason: null, blockedFrom: null, reviewPending: false });
    expect(await logOf('t_work')).toContain('Reply: Use 21%');
    // TODOAP-REQ-36 unchanged: the reply is posted in the work conversation and the agent woken.
    expect(channelManager.saveMessage.mock.calls.filter((c) => c[0].channelId === 'ch_work_t_work').map((c) => c[0].content.text)).toEqual(['Use 21%']);
    expect(wake.mock.calls.map((c) => [c[0], c[1]])).toEqual([['ch_work_t_work', ATLAS]]);
  });
});

describe('migration 20261126_008_blocked_from', () => {
  it('[APO-AC-10] sets blockedFrom "working" on blocked tasks and null on every other node lacking it, keeps set values, and is idempotent', async () => {
    await db.collection('todo_nodes').insertMany([
      { nodeId: 'm_blocked', workspaceId: WS, kind: 'task', state: 'blocked', blockedReason: 'why' },
      { nodeId: 'm_review', workspaceId: WS, kind: 'task', state: 'review' },
      { nodeId: 'm_group', workspaceId: WS, kind: 'group' },
      { nodeId: 'm_new', workspaceId: WS, kind: 'task', state: 'blocked', blockedReason: 'why', blockedFrom: 'review' },
    ]);
    await blockedFromMigration.up(db);
    await blockedFromMigration.up(db);
    expect(await raw('m_blocked')).toMatchObject({ blockedFrom: 'working' });
    expect(await raw('m_review')).toMatchObject({ blockedFrom: null });
    expect(await raw('m_group')).toMatchObject({ blockedFrom: null });
    expect(await raw('m_new')).toMatchObject({ blockedFrom: 'review' });
    await blockedFromMigration.down!(db);
    expect('blockedFrom' in (await raw('m_blocked'))).toBe(false);
  });
});
