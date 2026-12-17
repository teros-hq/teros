/**
 * Autoplay only (docs/specs/tasks/20261126_autoplay-only.md, APO) — the
 * conversations side: no delegation (APO-REQ-3) and a working
 * create-conversation (APO-REQ-4).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db) with the real
 * ChannelManager and WorkspaceService; handleConversationAction is called the
 * way the MCA connection manager calls it.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import migration from '../../src/migrations/20261126_009_drop_delegation_subscriptions';
import { ChannelManager } from '../../src/services/channel-manager';
import { handleConversationAction } from '../../src/services/mca-connection-manager.queries-conversations';
import { WorkspaceService } from '../../src/services/workspace-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_apo_conversations_test_${Date.now()}`;

const W = 'ws_apo_w';
const OTHER = 'ws_apo_other';
const OWNER = 'user_apo_owner';
const A = 'agent_apo_a';
const B = 'agent_apo_b';
const FOREIGN = 'agent_apo_foreign';
const CALLER = 'ch_apo_caller';

type Any = any;

let client: MongoClient;
let db: Db;
let channelManager: ChannelManager;
const createSubs = mock(async (_inputs: Any[]) => []);
const emit = mock((_event: string, ..._args: unknown[]) => true);

function ctx(): Any {
  return {
    db,
    channelManager,
    workspaceService: new WorkspaceService(db, {} as Any),
    mcaEventSubscriptionService: { createChannelSubscriptionsBatch: createSubs },
    pubSubService: { broadcastToTopic: mock(() => {}) },
    emit,
  };
}

/** As the MCA connection manager calls it: the conversation's user and agent. */
function action(name: string, params: Record<string, unknown>): Promise<Any> {
  return handleConversationAction(ctx(), name, params, { userId: OWNER, agentId: A, onlyWorkspaceId: W }, A, { ownerId: OWNER } as Any);
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  for (const col of ['channels', 'workspaces', 'workspace_members', 'agents', 'subscriptions_channel']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('workspaces').insertMany([
    { workspaceId: W, ownerId: OWNER, status: 'active', name: 'W' },
    { workspaceId: OTHER, ownerId: 'user_other', status: 'active', name: 'Other' },
  ]);
  await db.collection('agents').insertMany([
    { agentId: A, workspaceId: W, name: 'Alice' },
    { agentId: B, workspaceId: W, name: 'Bea' },
    { agentId: FOREIGN, workspaceId: OTHER, name: 'Foreign' },
  ]);
  await db.collection('channels').insertOne({
    channelId: CALLER,
    userId: OWNER,
    agentId: A,
    workspaceId: W,
    status: 'active',
    scope: 'personal',
    metadata: { name: 'Caller' },
  });
  channelManager = new ChannelManager(db, {} as Any);
  createSubs.mockClear();
  emit.mockClear();
});

describe('no delegation (APO-REQ-3)', () => {
  it('[APO-AC-4] the conversations app offers no delegate-task', () => {
    const dir = join(import.meta.dir, '../../../../mcas/mca.teros.conversations');
    const tools = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8')).tools.map((t: Any) => t.name);
    expect(tools).toContain('create-conversation');
    expect(tools).toContain('send-message');
    expect(tools).not.toContain('delegate-task');
    const index = readFileSync(join(dir, 'src/index.ts'), 'utf8');
    expect(index).not.toContain('delegate-task');
  });

  it('[APO-AC-4] create_channel creates no child and subscribes nobody, even when asked for a parent', async () => {
    const res = await action('create_channel', { agentId: B, callerChannelId: CALLER, parentChannelId: CALLER });
    const created = await db.collection('channels').findOne({ channelId: res.channelId });
    expect(created?.originChannelId).toBeUndefined();
    expect(createSubs).not.toHaveBeenCalled();
    expect(await db.collection('subscriptions_channel').countDocuments()).toBe(0);
  });

  it('[APO-AC-4] the migration drops the parent subscriptions an old delegation left, and keeps the rest', async () => {
    await db.collection('channels').insertOne({ channelId: 'ch_child', userId: OWNER, agentId: B, workspaceId: W, originChannelId: CALLER });
    await db.collection('subscriptions_channel').insertMany([
      { id: 's1', topic: 'channel:*', channelId: CALLER, rules: [{ channelId: 'ch_child' }], mode: 'notify' },
      { id: 's2', topic: 'channel:turn_end', channelId: CALLER, rules: [{ channelId: 'ch_child' }], mode: 'wake' },
      // The voice worker's own subscriptions are not delegation.
      { id: 's3', topic: 'channel:turn_end', channelId: 'ch_voice', rules: [{ channelId: 'ch_worker' }], mode: 'notify' },
      { id: 's4', topic: 'channel:turn_end', channelId: CALLER, rules: [{ channelId: 'ch_unrelated' }], mode: 'wake' },
    ]);
    await migration.up(db);
    const left = (await db.collection('subscriptions_channel').find().toArray()).map((s) => s.id).sort();
    expect(left).toEqual(['s3', 's4']);
    expect((await db.collection('channels').findOne({ channelId: 'ch_child' }))?.originChannelId).toBe(CALLER);
    await migration.up(db);
    expect(await db.collection('subscriptions_channel').countDocuments()).toBe(2);
  });
});

describe('create-conversation (APO-REQ-4)', () => {
  it('[APO-AC-5] from a conversation of W, creates a listed conversation of B in W, returns its id and wakes nobody; send_message then wakes B', async () => {
    const res = await action('create_channel', { agentId: B, name: 'Report', callerChannelId: CALLER });
    expect(res).toMatchObject({ agentId: B, name: 'Report' });
    const created = await db.collection('channels').findOne({ channelId: res.channelId });
    expect(created).toMatchObject({ workspaceId: W, agentId: B, userId: OWNER });
    expect(created?.headless).toBeUndefined();
    expect(created?.originChannelId).toBeUndefined();
    // Listed like any other conversation of W.
    const listed = await channelManager.listUserChannels(OWNER, undefined, { workspaceId: W });
    expect(listed.channels.map((c: Any) => c.channelId)).toContain(res.channelId);
    // No message, no wake.
    expect(await db.collection('channel_messages').countDocuments({ channelId: res.channelId })).toBe(0);
    expect(emit).not.toHaveBeenCalled();

    await action('send_message', { channelId: res.channelId, message: 'Please draft it', senderType: 'agent', senderId: A });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0]).toBe('mca:send_message');
    expect((emit.mock.calls[0][1] as Any).channelId).toBe(res.channelId);
  });

  it("[APO-AC-5] the workspace is the calling conversation's: an agent of W that names another is refused", async () => {
    await expect(action('create_channel', { agentId: B, callerChannelId: CALLER, workspaceId: OTHER })).rejects.toThrow('Only a superagent');
    const res = await action('create_channel', { agentId: B, callerChannelId: CALLER });
    expect((await db.collection('channels').findOne({ channelId: res.channelId }))?.workspaceId).toBe(W);
  });

  it('[APO-AC-5] fails without a calling conversation, and for an agent the caller cannot use in W', async () => {
    await expect(action('create_channel', { agentId: B })).rejects.toThrow('callerChannelId is required');
    await expect(action('create_channel', { agentId: B, callerChannelId: 'ch_missing' })).rejects.toThrow('not found');
    await expect(action('create_channel', { agentId: FOREIGN, callerChannelId: CALLER })).rejects.toThrow('access to this agent');
    expect(await db.collection('channels').countDocuments()).toBe(1);
  });
});
