/**
 * Agent workspace scope (docs/specs/agents/agent-workspace-scope.md, AWSCOPE).
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db). Conversations run through
 * handleQueryConversations and Core through the callback routes, each with a
 * call grant, as the apps' processes reach them.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Readable } from 'node:stream';
import { type Db, MongoClient } from 'mongodb';
import { createMcaCallbackRoutes } from '../../src/routes/mca-callback-routes';
import { ChannelManager } from '../../src/services/channel-manager';
import { issueMcaCallGrant } from '../../src/services/mca-call-grants';
import { handleQueryConversations } from '../../src/services/mca-connection-manager.queries';
import { WorkspaceService } from '../../src/services/workspace-service';

type Any = any;

const A = 'work_aws_a';
const B = 'work_aws_b';
const OWNER = 'user_aws_owner';
const MEMBER = 'user_aws_member';
const AGENT_A = 'agent_aws_a';
const AGENT_B = 'agent_aws_b';
const SUPER = 'agent_aws_super';
const APP = 'app_aws_caller';
const CH_A = 'ch_aws_a';
const CH_B = 'ch_aws_b';
const CALLER = 'ch_aws_caller';

let client: MongoClient;
let db: Db;
let channelManager: ChannelManager;

beforeAll(async () => {
  client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017', { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(`teros_agent_scope_test_${Date.now()}`);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('workspaces').insertMany([
    { workspaceId: A, ownerId: OWNER, status: 'active', name: 'A' },
    { workspaceId: B, ownerId: OWNER, status: 'active', name: 'B' },
  ]);
  await db.collection('workspace_members').insertOne({ workspaceId: A, userId: MEMBER, role: 'write', status: 'active' });
  await db.collection('agents').insertMany([
    { agentId: AGENT_A, workspaceId: A, ownerId: OWNER, name: 'Ada' },
    { agentId: AGENT_B, workspaceId: B, ownerId: OWNER, name: 'Bea' },
    { agentId: SUPER, ownerId: OWNER, name: 'Alice' },
  ]);
  await db.collection('apps').insertMany([
    { appId: APP, mcaId: 'mca.teros.core', ownerId: A, ownerType: 'workspace' },
    { appId: 'app_a', mcaId: 'mca.x', ownerId: A, ownerType: 'workspace' },
    { appId: 'app_b', mcaId: 'mca.x', ownerId: B, ownerType: 'workspace' },
  ]);
  await db.collection('skills').insertMany([
    { skillId: 'skill_a', workspaceId: A, name: 'sa' },
    { skillId: 'skill_b', workspaceId: B, name: 'sb' },
  ]);
  const ch = (channelId: string, workspaceId: string, userId = OWNER, agentId = AGENT_A) => ({
    channelId, workspaceId, userId, agentId, status: 'active', scope: 'personal', metadata: { name: channelId }, lastMessageAt: '2026-12-13',
  });
  await db.collection('channels').insertMany([
    ch(CH_A, A), ch(CH_B, B, OWNER, AGENT_B), ch(CALLER, A), ch('ch_aws_member', A, MEMBER),
  ]);
  await db.collection('channel_messages').insertMany(
    [CH_A, CH_B].map((channelId, i) => ({
      messageId: `m${i}`, channelId, role: 'user', content: { type: 'text', text: 'the launch plan' }, timestamp: `2026-12-13T00:00:0${i}Z`,
    })),
  );
  channelManager = new ChannelManager(db, {} as Any);
});

const grant = (agentId?: string, userId = OWNER, appId = APP) => issueMcaCallGrant({ appId, userId, agentId, channelId: CALLER, workspaceId: A });

/** A Conversations action, as the app's process asks for it. */
async function ask(action: string, params: Record<string, unknown>, callGrant?: string): Promise<Any> {
  let reply: Any;
  const ctx = {
    db,
    channelManager,
    workspaceService: new WorkspaceService(db, {} as Any),
    volumeService: { getVolume: async () => null },
    pubSubService: { broadcastToTopic: mock(() => {}) },
    emit: mock(() => true),
    send: (_app: string, message: Any) => { reply = message; },
    resolveEffectiveAgentId: async () => undefined,
  } as Any;
  await handleQueryConversations(ctx, APP, { appId: APP, mcaId: 'mca.teros.conversations', ownerId: A } as Any, 'r1', action, params, callGrant);
  return reply;
}

/** A Core call, through the callback routes. */
async function core(path: string, body: Record<string, unknown>, segment: string): Promise<{ status: number; body: Any }> {
  const handler = createMcaCallbackRoutes({
    db,
    workspaceService: { createWorkspace: async () => ({ workspaceId: 'work_new' }) },
    provisioningService: { createAgentFromCore: async (x: Any) => ({ agentId: 'agent_new', ownerId: x.ownerId, workspaceId: x.workspaceId }) },
    pubSubService: { broadcastToWorkspace: async () => {}, broadcastToUser: () => {} },
    mcaService: { getMcaFromCatalog: async () => null },
    containerManager: {
      verifyCallbackToken: (key: string, token: string) => key === APP && token === 'tok',
      getInfo: (key: string) => (key === APP ? { mcaId: 'mca.teros.core' } : undefined),
      getCallbackTokenMcaId: (key: string) => (key === APP ? 'mca.teros.core' : undefined),
      touch() {},
    },
  } as Any);
  const url = `/mca/callback/${segment}${path}`;
  const req = Readable.from([JSON.stringify(body)]) as Any;
  Object.assign(req, { method: 'POST', url, headers: { 'x-app-id': APP, authorization: 'Bearer tok' } });
  const out = { status: 0, body: undefined as Any };
  const res: Any = {
    writeHead(status: number) { out.status = status; return res; },
    setHeader() {},
    end(data?: string) { out.body = data ? JSON.parse(data) : undefined; },
  };
  await handler(req, res, url);
  return out;
}

describe('Conversations', () => {
  it('[AWSCOPE-AC-1] an agent of a workspace lists and finds only its own conversations', async () => {
    const list = await ask('list_channels', { callerChannelId: CALLER }, grant(AGENT_A));
    expect(list.data.channels.map((c: Any) => c.channelId).sort()).toEqual([CH_A, CALLER].sort());
    const found = await ask('search_messages', { query: 'launch', callerChannelId: CALLER }, grant(AGENT_A));
    expect(found.data.results.map((r: Any) => r.channelId)).toEqual([CH_A]);
    for (const action of ['list_channels', 'search_messages']) {
      const other = await ask(action, { query: 'launch', workspaceId: B, callerChannelId: CALLER }, grant(AGENT_A));
      expect(other.error).toContain('Only a superagent');
    }
  });

  it('[AWSCOPE-AC-1] a superagent finds in every workspace, and lists in the one it names', async () => {
    const found = await ask('search_messages', { query: 'launch', callerChannelId: CALLER }, grant(SUPER));
    expect(found.data.results.map((r: Any) => r.channelId).sort()).toEqual([CH_A, CH_B]);
    const named = await ask('list_channels', { workspaceId: B, callerChannelId: CALLER }, grant(SUPER));
    expect(named.data.channels.map((c: Any) => c.channelId)).toEqual([CH_B]);
  });

  for (const [action, extra] of [
    ['get_channel_messages', {}],
    ['get_channel_summary', {}],
    ['send_message', { message: 'hi' }],
    ['rename_channel', { name: 'x' }],
    ['import_channel_attachment', { filename: 'f.txt' }],
    ['redact_by_value', { value: 'launch' }],
  ] as const) {
    it(`[AWSCOPE-AC-1] ${action} on another workspace: refused to its agent, not to a superagent`, async () => {
      const params = { channelId: CH_B, callerChannelId: CALLER, ...extra };
      expect((await ask(action, params, grant(AGENT_A))).error).toContain('Only a superagent');
      expect((await ask(action, params, grant(SUPER))).error ?? '').not.toContain('Only a superagent');
      expect((await ask(action, { ...params, channelId: CH_A }, grant(AGENT_A))).error ?? '').not.toContain('Only a superagent');
    });
  }

  it("[AWSCOPE-AC-5] a superagent's list stays in the calling conversation's workspace", async () => {
    const list = await ask('list_channels', { callerChannelId: CALLER }, grant(SUPER));
    expect(list.data.channels.map((c: Any) => c.channelId).sort()).toEqual([CH_A, CALLER].sort());
    expect(list.data.channels.every((c: Any) => c.workspaceId === A)).toBe(true);
    const fromB = await ask('list_channels', { callerChannelId: CH_B }, grant(SUPER));
    expect(fromB.data.channels.map((c: Any) => c.channelId)).toEqual([CH_B]);
  });

  it('[AWSCOPE-AC-5] a superagent lists a named workspace, or every one with "*"', async () => {
    const named = await ask('list_channels', { workspaceId: B, callerChannelId: CALLER }, grant(SUPER));
    expect(named.data.channels.map((c: Any) => c.channelId)).toEqual([CH_B]);
    const all = await ask('list_channels', { workspaceId: '*', callerChannelId: CALLER }, grant(SUPER));
    expect(all.data.channels.map((c: Any) => c.channelId).sort()).toEqual([CH_A, CH_B, CALLER].sort());
  });

  it('[AWSCOPE-AC-5] an agent of a workspace stays in it, and "*" is refused', async () => {
    const list = await ask('list_channels', { callerChannelId: CH_B }, grant(AGENT_A));
    expect(list.data.channels.every((c: Any) => c.workspaceId === A)).toBe(true);
    const all = await ask('list_channels', { workspaceId: '*', callerChannelId: CALLER }, grant(AGENT_A));
    expect(all.error).toContain('Only a superagent');
  });

  it('[AWSCOPE-AC-2] only a superagent creates a conversation in another workspace', async () => {
    const params = { agentId: AGENT_B, workspaceId: B, callerChannelId: CALLER };
    expect((await ask('create_channel', params, grant(AGENT_A))).error).toContain('Only a superagent');
    const made = await ask('create_channel', params, grant(SUPER));
    expect(made.data).toMatchObject({ agentId: AGENT_B, workspaceId: B });
    const here = await ask('create_channel', { agentId: AGENT_A, callerChannelId: CALLER }, grant(SUPER));
    expect(here.data.workspaceId).toBe(A);
    // The agent has to be usable in the workspace.
    expect((await ask('create_channel', { agentId: AGENT_B, callerChannelId: CALLER }, grant(SUPER))).error).toBeTruthy();
  });

  it("[AWSCOPE-AC-4] a member's call reaches neither the owner's private conversations nor their other workspaces", async () => {
    const list = await ask('list_channels', { callerChannelId: 'ch_aws_member' }, grant(AGENT_A, MEMBER));
    expect(list.data.channels.map((c: Any) => c.channelId)).toEqual(['ch_aws_member']);
    const named = await ask('list_channels', { workspaceId: B, callerChannelId: 'ch_aws_member' }, grant(SUPER, MEMBER));
    expect(named.error).toContain('Access denied');
  });

  it('[AWSCOPE-AC-4] a grant of another app is refused, and no grant stays in the app workspace', async () => {
    expect((await ask('list_channels', {}, grant(SUPER, OWNER, 'app_other'))).error).toContain('not valid');
    expect((await ask('list_channels', {}, 'call_unknown')).error).toContain('not valid');
    const none = await ask('list_channels', { callerChannelId: CALLER });
    expect(none.data.channels.every((c: Any) => c.workspaceId === A)).toBe(true);
  });
});

describe('Teros Core', () => {
  const refused = async (path: string, body: Record<string, unknown>) => {
    const r = await core(path, body, grant(AGENT_A));
    expect([path, r.status, r.body.code]).toEqual([path, 403, 'OTHER_WORKSPACE']);
    const s = await core(path, body, grant(SUPER));
    expect([path, s.body?.code]).toEqual([path, undefined]);
  };

  it('[AWSCOPE-AC-3] every route refuses an agent what belongs to another workspace', async () => {
    const calls: [string, Record<string, unknown>][] = [
      ['/resources/agents', { action: 'list', workspaceId: B }],
      [`/resources/agents/${AGENT_B}`, { action: 'get' }],
      [`/resources/agents/${AGENT_B}`, { action: 'update', name: 'x' }],
      [`/resources/agents/${AGENT_B}/apps`, {}],
      [`/resources/agents/${AGENT_B}/providers`, { action: 'get' }],
      [`/resources/workspaces/${B}`, { action: 'get' }],
      [`/resources/workspaces/${B}`, { action: 'update', name: 'x' }],
      [`/resources/workspaces/${B}/apps`, {}],
      [`/resources/workspaces/${B}/agents`, {}],
      ['/resources/apps', { action: 'install', mcaId: 'mca.x', ownerId: B }],
      ['/resources/apps/app_b', { action: 'get' }],
      ['/resources/apps/app_b', { action: 'rename', name: 'y' }],
      ['/resources/apps/app_b/access', {}],
      ['/resources/apps/app_b/permissions', {}],
      ['/resources/apps/app_a/secrets', { action: 'copy', sourceAppId: 'app_b' }],
      ['/resources/access', { agentId: AGENT_A, appId: 'app_b' }],
      ['/resources/access', { agentId: AGENT_B, appId: 'app_a' }],
      [`/resources/access/${AGENT_B}/app_b`, {}],
      ['/resources/skills', { action: 'list', workspaceId: B }],
      ['/resources/skills', { action: 'create', workspaceId: B, name: 'n', content: 'c' }],
      ['/resources/skills/skill_b', { action: 'update', name: 'n' }],
      ['/resources/skills/access', { agentId: AGENT_A, skillId: 'skill_b' }],
      [`/resources/skills/access/${AGENT_B}/skill_b`, { action: 'revoke' }],
      [`/resources/skills/agent/${AGENT_B}`, {}],
    ];
    for (const [path, body] of calls) await refused(path, body);
    expect(await db.collection('agents').findOne({ agentId: SUPER })).toBeTruthy();
    await refused(`/resources/agents/${SUPER}`, { action: 'get' });
  });

  it('[AWSCOPE-AC-3] an agent of a workspace makes no workspace and no superagent', async () => {
    await refused('/resources/workspaces', { action: 'create', name: 'New' });
    const profile = { action: 'create', name: 'N', fullName: 'N', role: 'r', intro: 'i' };
    await refused('/resources/agents', { ...profile, workspaceId: null });
    expect((await core('/resources/agents', profile, grant(AGENT_A))).body.workspaceId).toBe(A);
    expect((await core('/resources/agents', profile, grant(SUPER))).body.workspaceId).toBeUndefined();
  });

  it('[AWSCOPE-AC-3] its lists hold its workspace and the agents of it', async () => {
    const ids = async (path: string, key: string, id: string, agent: string) =>
      (await core(path, { action: 'list' }, grant(agent))).body[key].map((x: Any) => x[id]).sort();
    expect(await ids('/resources/workspaces', 'workspaces', 'workspaceId', AGENT_A)).toEqual([A]);
    expect(await ids('/resources/agents', 'agents', 'agentId', AGENT_A)).toEqual([AGENT_A]);
    expect(await ids('/resources/workspaces', 'workspaces', 'workspaceId', SUPER)).toEqual([A, B]);
    expect((await core(`/resources/agents/${AGENT_A}`, { action: 'get' }, grant(AGENT_A))).status).toBe(200);
    expect((await core('/resources/unknown', {}, grant(AGENT_A))).status).toBe(403);
  });

  it("[AWSCOPE-AC-4] a member's superagent call stays in what the member can open, and no grant in the app workspace", async () => {
    expect((await core(`/resources/workspaces/${B}`, { action: 'get' }, grant(SUPER, MEMBER))).status).toBe(403);
    expect((await core(`/resources/workspaces/${B}`, { action: 'get' }, APP)).status).toBe(403);
    expect((await core(`/resources/workspaces/${A}`, { action: 'get' }, APP)).status).toBe(200);
  });
});
