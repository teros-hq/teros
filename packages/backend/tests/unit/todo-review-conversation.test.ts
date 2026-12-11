/**
 * The review conversation (docs/specs/tasks/20261126_autoplay-only.md,
 * APO-REQ-6): a task entering review with an agent reviewer gets a review
 * conversation of that reviewer, started by the reviewer's autoplay at a free
 * slot, stored on the task (`reviewChannelId`) and woken again on a later
 * round; the reviewer's latest conversation receives nothing.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db), with the channel
 * manager, pub/sub and wake-up callback stubbed — the harness of
 * todo-autoplay.test.ts.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { type Db, MongoClient } from 'mongodb';
import { AgentRunnerRegistry } from '../../src/services/agent-runner';
import { getMcaActionDeps, setMcaActionDeps, type McaActionCtx } from '../../src/mca-actions';
import { todoCapability } from '../../src/mca-actions/todo';
import { updateTodoNodeRunning } from '../../src/handlers/message/todo-running';
import reviewConversationMigration from '../../src/migrations/20261126_007_review_conversation';
import {
  TodoAutoplayService,
  SYSTEM_SENDER,
  buildTodoReviewMessage,
  buildTodoReviewRoundMessage,
} from '../../src/services/todo-autoplay-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_todo_review_conv_test_${Date.now()}`;

const MCA_ID = 'mca.teros.todo-list';
const WS = 'ws_rv_1';
const APP = 'app_rv_1';
const OWNER = 'user_owner';
const ATLAS = 'agent_atlas'; // the executor
const BEA = 'agent_bea'; // the reviewer
const CORA = 'agent_cora'; // another reviewer

const ctx: McaActionCtx = { mcaId: MCA_ID, appId: APP };

type Any = any;

let client: MongoClient;
let db: Db;
let svc: TodoAutoplayService;
let channelSeq = 0;
let previousDeps: ReturnType<typeof getMcaActionDeps>;

const pubSub = { broadcastToTopic: mock((_topic: string, _payload: Any) => {}) };
const wake = mock(async (_channelId: string, _agentId: string, _text: string, _kind?: string) => {});
const todoSubs = {
  notifySubscribers: mock((_workspaceId: string, _event: Any) => {}),
  injectIntoChannel: mock((..._args: Any[]) => {}),
};
const channelManager = {
  createChannel: mock(async (_userId: string, agentId: string, _meta: Any, opts: Any): Promise<Any> => {
    const channelId = `ch_new_${++channelSeq}`;
    // The conversation exists with its agent, as the real channel manager leaves it.
    await db.collection('channels').insertOne({ channelId, agentId, workspaceId: opts?.workspaceId, running: false });
    return { channelId };
  }),
  saveMessage: mock(async (_msg: Any) => {}),
  createMessageId: () => `msg_${Date.now()}_${Math.random()}`,
  getChannel: mock(async (channelId: string): Promise<Any> => db.collection('channels').findOne({ channelId })),
  getUserSender: mock(async (userId: string): Promise<Any> => ({ type: 'user', id: userId, name: `name ${userId}` })),
};

/** A task of ATLAS reviewed by `reviewer`, in `state`, with its work conversation. */
async function reviewedTask(nodeId: string, reviewer: { kind: 'agent' | 'user'; id: string }, extra: Record<string, unknown> = {}) {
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
    assignee: { kind: 'agent', id: ATLAS },
    assignedAt: 1,
    reviewer,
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

/** Let fire-and-forget scheduling settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
}

/** The wake calls made into a conversation. */
function wakesOf(channelId: string): Any[] {
  return wake.mock.calls.filter((c) => c[0] === channelId);
}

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
    agentRunners: previousDeps.agentRunners,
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
  await db.collection('agents').insertMany([
    { agentId: ATLAS, workspaceId: WS, name: 'Atlas' },
    { agentId: BEA, workspaceId: WS, name: 'Bea' },
    { agentId: CORA, workspaceId: WS, name: 'Cora' },
  ]);
  // Bea's latest conversation: the old note landed here; now nothing must.
  await db.collection('channels').insertOne({
    channelId: 'ch_bea_latest',
    agentId: BEA,
    workspaceId: WS,
    status: 'active',
    lastMessageAt: new Date(),
    running: false,
  });
  pubSub.broadcastToTopic.mockClear();
  wake.mockClear();
  todoSubs.notifySubscribers.mockClear();
  todoSubs.injectIntoChannel.mockClear();
  channelManager.createChannel.mockClear();
  channelManager.saveMessage.mockClear();
  svc = new TodoAutoplayService(db, pubSub as Any, channelManager as Any, 5);
  svc.setWakeUpCallback(wake);
  setMcaActionDeps({ todoAutoplay: svc, todoSubscriptions: todoSubs as Any, agentRunners: undefined });
});

describe('APO-REQ-6 — the review conversation', () => {
  it('[APO-AC-6] entering review with agent B as reviewer starts a review conversation of B through its autoplay, stored on the task and listed in the detail; B\'s latest conversation receives nothing', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_1', { kind: 'agent', id: BEA });

    await call('set-state', { nodeId: 't_1', state: 'review' });
    await settle();

    // A new conversation of B, headless, in the workspace, billed to the owner.
    expect(channelManager.createChannel).toHaveBeenCalledTimes(1);
    const [userId, agentId, meta, opts] = channelManager.createChannel.mock.calls[0];
    expect(userId).toBe(OWNER);
    expect(agentId).toBe(BEA);
    expect(meta).toEqual({ name: 'Review: Task t_1' });
    expect(opts).toEqual({ workspaceId: WS, headless: true });

    // Stored on the task, separate from the work conversation; the round is delivered.
    const node = await raw('t_1');
    expect(node.reviewChannelId).toBe('ch_new_' + channelSeq);
    expect(node.reviewChannelId).not.toBe(node.channelId);
    expect(node.channelId).toBe('ch_work_t_1');
    expect(node.reviewPending).toBe(false);
    expect(node.log.map((l: Any) => l.text)).toEqual([
      'working → review',
      'Autoplay: review started by Bea',
      'Linked review conversation',
    ]);

    // The first message: the task, its instructions, its output, what to do.
    expect(channelManager.saveMessage).toHaveBeenCalledTimes(1);
    const saved = channelManager.saveMessage.mock.calls[0][0];
    expect(saved).toMatchObject({ channelId: node.reviewChannelId, role: 'user', userId: OWNER, sender: SYSTEM_SENDER });
    const text: string = saved.content.text;
    expect(text).toBe(buildTodoReviewMessage(node, { path: [] }));
    expect(text).toContain('## Task: Task t_1');
    expect(text).toContain('- [ ] gather numbers');
    expect(text).toContain('The October report: revenue up 12 %.');
    expect(text).toContain('set the state to `done`');
    expect(text).toContain('set the state to `working` with `todo-list_set-state` and a `reply`');
    expect(wake).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledWith(node.reviewChannelId, BEA, text, 'autorun');

    // B's latest conversation receives nothing.
    expect(wakesOf('ch_bea_latest')).toEqual([]);
    expect(todoSubs.injectIntoChannel).not.toHaveBeenCalled();
    expect(channelManager.saveMessage.mock.calls.filter((c) => c[0].channelId === 'ch_bea_latest')).toEqual([]);

    // The detail lists it: every read carries the review conversation.
    const got = await call('get-node', { nodeId: 't_1' });
    expect(got.node.reviewChannelId).toBe(node.reviewChannelId);
    expect(got.node.channelId).toBe('ch_work_t_1');
    const tree = await call('get-tree', {});
    const listed = JSON.stringify(tree);
    expect(listed).toContain(`"reviewChannelId":"${node.reviewChannelId}"`);

    // Broadcast to every member like every server-side node write.
    const changed = pubSub.broadcastToTopic.mock.calls.filter(
      (c) => c[1]?.type === 'todo_node_changed' && c[1]?.action === 'review-start',
    );
    expect(changed.length).toBeGreaterThan(0);
    expect(changed[0][1].node.reviewChannelId).toBe(node.reviewChannelId);
  });

  it('[APO-AC-6] the review counts against B\'s slots like a task: no free slot, no review; a running review turn holds a slot', async () => {
    await runner(BEA, 1, true);
    // B is busy on a task of its own: its one slot is taken.
    await reviewedTask('t_own', { kind: 'user', id: OWNER }, {
      assignee: { kind: 'agent', id: BEA },
      channelId: 'ch_own',
      running: true,
      plannedFor: '2000-01-01',
    });
    await reviewedTask('t_2', { kind: 'agent', id: BEA });
    await call('set-state', { nodeId: 't_2', state: 'review' });
    await settle();
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect(await raw('t_2')).toMatchObject({ state: 'review', reviewPending: true, reviewChannelId: null });

    // The slot frees: the next cycle starts the review before anything new.
    await db.collection('todo_nodes').updateOne({ nodeId: 't_own' }, { $set: { running: false, state: 'review' } });
    await svc.scheduleAgentTasks(WS, BEA);
    const reviewChannelId = (await raw('t_2')).reviewChannelId;
    expect(typeof reviewChannelId).toBe('string');

    // While the review turn runs, it holds B's only slot: a pending task of B waits.
    await db.collection('channels').updateOne({ channelId: reviewChannelId }, { $set: { running: true } });
    expect(await svc.countActive(WS, BEA)).toBe(1);
    await reviewedTask('t_next', { kind: 'user', id: OWNER }, {
      assignee: { kind: 'agent', id: BEA },
      state: 'pending',
      channelId: null,
      plannedFor: '2000-01-01',
    });
    channelManager.createChannel.mockClear();
    await svc.scheduleAgentTasks(WS, BEA);
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect((await raw('t_next')).state).toBe('pending');

    // The review turn ends: the slot is free again and the task starts.
    await db.collection('channels').updateOne({ channelId: reviewChannelId }, { $set: { running: false } });
    expect(await svc.countActive(WS, BEA)).toBe(0);
    await svc.scheduleAgentTasks(WS, BEA);
    expect((await raw('t_next')).state).toBe('working');
  });

  it('[APO-AC-6] two cycles at once deliver a round once', async () => {
    await runner(BEA, 2, true);
    await reviewedTask('t_race', { kind: 'agent', id: BEA }, { state: 'review', reviewPending: true });
    await Promise.all([svc.scheduleAgentTasks(WS, BEA), svc.scheduleAgentTasks(WS, BEA)]);
    expect(channelManager.createChannel).toHaveBeenCalledTimes(1);
    expect(wake).toHaveBeenCalledTimes(1);
  });

  it('[APO-AC-6] a running review turn holds its slot for a cycle that overlaps another cycle still starting a task', async () => {
    await runner(BEA, 2, true);
    await reviewedTask('t_rv', { kind: 'agent', id: BEA }, { state: 'review', reviewChannelId: 'ch_rv_live' });
    await db.collection('channels').insertOne({ channelId: 'ch_rv_live', agentId: BEA, workspaceId: WS, running: true });
    for (const nodeId of ['t_p1', 't_p2']) {
      await reviewedTask(nodeId, { kind: 'user', id: OWNER }, {
        assignee: { kind: 'agent', id: BEA },
        state: 'pending',
        channelId: null,
        plannedFor: '2000-01-01',
        position: nodeId === 't_p1' ? 0 : 1,
      });
    }
    let reached = () => {};
    const atCreate = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let creates = 0;
    const gated = {
      ...channelManager,
      createChannel: async (...args: Any[]): Promise<Any> => {
        creates++;
        if (creates === 1) {
          reached();
          await held;
        }
        return (channelManager.createChannel as Any)(...args);
      },
    };
    const racer = new TodoAutoplayService(db, pubSub as Any, gated as Any, 5);
    racer.setWakeUpCallback(wake);

    const slow = racer.scheduleAgentTasks(WS, BEA);
    await atCreate;
    await racer.scheduleAgentTasks(WS, BEA);
    expect(creates).toBe(1);
    release();
    await slow;
    await settle();

    expect(creates).toBe(1);
    expect(await db.collection('todo_nodes').countDocuments({ nodeId: { $in: ['t_p1', 't_p2'] }, state: 'pending' })).toBe(1);
  });

  it('[APO-AC-7] sent back and reviewed again, the task wakes the same review conversation', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_3', { kind: 'agent', id: BEA });
    await call('set-state', { nodeId: 't_3', state: 'review' });
    await settle();
    const first = (await raw('t_3')).reviewChannelId;
    expect(typeof first).toBe('string');

    // B sends it back with a note; the executor reworks it and delivers again.
    await call('set-state', { nodeId: 't_3', state: 'working', reply: 'Add the September comparison', callerUserId: OWNER });
    expect((await raw('t_3')).reviewPending).toBe(false);
    await db.collection('todo_nodes').updateOne(
      { nodeId: 't_3' },
      { $set: { output: { format: 'markdown', markdown: 'Revenue up 12 % (September: up 4 %).' } } },
    );
    wake.mockClear();
    channelManager.saveMessage.mockClear();
    await call('set-state', { nodeId: 't_3', state: 'review' });
    await settle();

    expect(channelManager.createChannel).toHaveBeenCalledTimes(1); // no second conversation
    const node = await raw('t_3');
    expect(node.reviewChannelId).toBe(first);
    expect(node.reviewPending).toBe(false);
    expect(node.log.map((l: Any) => l.text)).toContain('Autoplay: review round sent to Bea');
    const round = channelManager.saveMessage.mock.calls.filter((c) => c[0].channelId === first);
    expect(round.length).toBe(1);
    expect(round[0][0].content.text).toBe(buildTodoReviewRoundMessage(node));
    expect(round[0][0].content.text).toContain('back in review');
    expect(round[0][0].content.text).toContain('September: up 4 %');
    expect(wakesOf(first as string)).toEqual([[first, BEA, round[0][0].content.text, 'autorun']]);
    expect(wakesOf('ch_bea_latest')).toEqual([]);
  });

  it('[APO-AC-8] with B\'s autoplay off the task waits in review with no review conversation until autoplay is on', async () => {
    await runner(BEA, 1, false);
    await reviewedTask('t_4', { kind: 'agent', id: BEA });
    await call('set-state', { nodeId: 't_4', state: 'review' });
    await settle();
    await svc._runPeriodicScheduleForTest();
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect(wake).not.toHaveBeenCalled();
    expect(await raw('t_4')).toMatchObject({ state: 'review', reviewChannelId: null, reviewPending: true });

    // The workspace globally paused keeps it waiting too, even with B's play on.
    await svc.setGlobalPlay(WS, false);
    await call('set-agent-play', { agentId: BEA, enabled: true, callerUserId: OWNER });
    await settle();
    expect(channelManager.createChannel).not.toHaveBeenCalled();

    // Autoplay on: the review starts.
    await svc.setGlobalPlay(WS, true);
    await settle();
    expect(channelManager.createChannel).toHaveBeenCalledTimes(1);
    expect(typeof (await raw('t_4')).reviewChannelId).toBe('string');
  });

  it('[APO-AC-8] a reviewer with no runner never gets a review conversation, and a round left undelivered ends with the review', async () => {
    await reviewedTask('t_5', { kind: 'agent', id: BEA });
    await call('set-state', { nodeId: 't_5', state: 'review' });
    await settle();
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect((await raw('t_5')).reviewPending).toBe(true);
    await call('set-state', { nodeId: 't_5', state: 'done' });
    expect(await raw('t_5')).toMatchObject({ state: 'done', reviewPending: false, reviewChannelId: null });
  });

  it('[APO-AC-6] a human reviewer is unchanged: no round, no conversation', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_6', { kind: 'user', id: OWNER });
    await call('set-state', { nodeId: 't_6', state: 'review' });
    await settle();
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect(await raw('t_6')).toMatchObject({ reviewPending: false, reviewChannelId: null });
  });

  it('[APO-AC-6] a Claude Code reviewer keeps its own review session (startReview), outside the queue', async () => {
    await db.collection('agents').updateOne({ agentId: BEA }, { $set: { runner: 'claude-code' } });
    await runner(BEA, 1, true);
    const startReview = mock(async (_ws: string, node: Any) => node);
    const registry = new AgentRunnerRegistry();
    registry.register({
      id: 'claude-code',
      credentialProviderTypes: ['anthropic'],
      results: { kind: 'tasks-mcp', tokenScope: 'tasks:run' },
      startTask: async (_ws: string, node: Any) => node,
      startReview,
      stop: async () => {},
      resume: async () => ({ sessionRef: 't', resumed: false }),
      holds: () => false,
      hasWatch: () => false,
    });
    setMcaActionDeps({ agentRunners: registry });
    svc.setAgentRunners(registry);
    await reviewedTask('t_7', { kind: 'agent', id: BEA });
    await call('set-state', { nodeId: 't_7', state: 'review' });
    await settle();
    expect(startReview).toHaveBeenCalledTimes(1);
    expect(startReview.mock.calls[0][2]).toBe(BEA);
    expect(channelManager.createChannel).not.toHaveBeenCalled();
    expect(await raw('t_7')).toMatchObject({ reviewPending: false, reviewChannelId: null });
  });

  it('[APO-AC-7] a round for a new reviewer opens that reviewer\'s own review conversation', async () => {
    await runner(BEA, 1, true);
    await runner(CORA, 1, true);
    await reviewedTask('t_8', { kind: 'agent', id: BEA });
    await call('set-state', { nodeId: 't_8', state: 'review' });
    await settle();
    const beas = (await raw('t_8')).reviewChannelId;
    await call('set-state', { nodeId: 't_8', state: 'working' });
    await call('set-reviewer', { nodeId: 't_8', reviewer: { kind: 'agent', id: CORA } });
    await call('set-state', { nodeId: 't_8', state: 'review' });
    await settle();
    const coras = (await raw('t_8')).reviewChannelId;
    expect(coras).not.toBe(beas);
    expect(channelManager.createChannel.mock.calls.map((c) => c[1])).toEqual([BEA, CORA]);
    expect(wakesOf(coras)[0][1]).toBe(CORA);
  });

  it('[APO-AC-6] a failed review start gives the round back with the error for the next cycle', async () => {
    await runner(BEA, 1, true);
    await reviewedTask('t_9', { kind: 'agent', id: BEA }, { state: 'review', reviewPending: true });
    const original = channelManager.createChannel.getMockImplementation();
    channelManager.createChannel.mockImplementation(async () => {
      throw new Error('boom: no host');
    });
    try {
      await svc.scheduleAgentTasks(WS, BEA);
      const node = await raw('t_9');
      expect(node).toMatchObject({ state: 'review', reviewPending: true, reviewChannelId: null, startFailCount: 1 });
      expect(node.log.map((l: Any) => l.text)).toContain('Autoplay: review start failed (attempt 1/2): boom: no host');
      expect(wake).not.toHaveBeenCalled();
      // The cap (the second failure) blocks the task: todo-blocked-review.test.ts (APO-AC-9).
    } finally {
      channelManager.createChannel.mockImplementation(original as Any);
    }
  });
});

describe('TODOAP-REQ-39 — a review in progress shows on the task', () => {
  /** A task in review with BEA's review conversation `ch_rev_<id>` (running or not). */
  async function inReview(nodeId: string, channelRunning: boolean, extra: Record<string, unknown> = {}) {
    await reviewedTask(nodeId, { kind: 'agent', id: BEA }, { state: 'review', reviewChannelId: `ch_rev_${nodeId}`, ...extra });
    await db.collection('channels').insertOne({ channelId: `ch_rev_${nodeId}`, agentId: BEA, workspaceId: WS, running: channelRunning });
  }

  it('[TODOAP-AC-52] reviewRunning is true exactly while a turn runs in the review conversation, and reads carry it', async () => {
    await inReview('t_rr', true);

    const on = await updateTodoNodeRunning(db, svc, 'ch_rev_t_rr', true);
    expect(on?.reviewRunning).toBe(true);
    // The work conversation's flag is another thing: it stays as it was.
    expect((await raw('t_rr')).running).toBe(false);
    expect((await call('get-node', { nodeId: 't_rr' })).node.reviewRunning).toBe(true);

    const off = await updateTodoNodeRunning(db, svc, 'ch_rev_t_rr', false);
    expect(off?.reviewRunning).toBe(false);
    expect((await call('get-node', { nodeId: 't_rr' })).node.reviewRunning).toBe(false);
  });

  it('[TODOAP-AC-52] a turn in the review conversation of a task that is not in review does not set the flag', async () => {
    await inReview('t_back', true, { state: 'working' });
    expect(await updateTodoNodeRunning(db, svc, 'ch_rev_t_back', true)).toBeNull();
    expect((await raw('t_back')).reviewRunning).toBeUndefined();
  });

  it('[TODOAP-AC-52] leaving review clears the flag', async () => {
    await inReview('t_leave', true, { reviewRunning: true });
    await call('set-state', { nodeId: 't_leave', state: 'done', callerUserId: OWNER });
    expect((await raw('t_leave')).reviewRunning).toBe(false);
  });

  it('[TODOAP-AC-52] the periodic cycle resets the flag when the review conversation is not running, and keeps it while it is', async () => {
    await inReview('t_zombie', false, { reviewRunning: true });
    await inReview('t_live', true, { reviewRunning: true });

    await (svc as Any)._runPeriodicSchedule();

    expect((await raw('t_zombie')).reviewRunning).toBe(false);
    expect((await raw('t_live')).reviewRunning).toBe(true);
  });
});

describe('migration 20261126_007_review_conversation', () => {
  it('[APO-AC-6] sets reviewChannelId null and reviewPending false on every node lacking them, keeps set values, and is idempotent', async () => {
    await db.collection('todo_nodes').insertMany([
      { nodeId: 'm_old', workspaceId: WS, kind: 'task', state: 'review', reviewer: { kind: 'agent', id: BEA } },
      { nodeId: 'm_group', workspaceId: WS, kind: 'group' },
      { nodeId: 'm_new', workspaceId: WS, kind: 'task', state: 'review', reviewChannelId: 'ch_x', reviewPending: true },
    ]);
    await reviewConversationMigration.up(db);
    await reviewConversationMigration.up(db);
    expect(await raw('m_old')).toMatchObject({ reviewChannelId: null, reviewPending: false });
    expect(await raw('m_group')).toMatchObject({ reviewChannelId: null, reviewPending: false });
    expect(await raw('m_new')).toMatchObject({ reviewChannelId: 'ch_x', reviewPending: true });
    await reviewConversationMigration.down!(db);
    const back = await raw('m_old');
    expect('reviewChannelId' in back).toBe(false);
    expect('reviewPending' in back).toBe(false);
  });
});
