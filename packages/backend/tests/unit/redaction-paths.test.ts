import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maskSecret, type Message } from '@teros/shared';
import { type Db, MongoClient } from 'mongodb';
import { createListChannelsHandler } from '../../src/handlers/domains/channel/list';
import { handleStreamEvent } from '../../src/handlers/message/agent-loop';
import { createStreamingHelpers, createStreamingState } from '../../src/handlers/message/streaming-state';
import { ChannelManager } from '../../src/services/channel-manager';
import { InternalLLMService } from '../../src/services/internal-llm-service';
import { handleConversationAction } from '../../src/services/mca-connection-manager.queries-conversations';
import { PubSubService } from '../../src/services/pubsub-service';
import { SuggestedPromptsService } from '../../src/services/suggested-prompts-service';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_redaction_paths_test_${Date.now()}`;

const W = 'ws_rp';
const OWNER = 'user_rp_owner';
const MEMBER = 'user_rp_member';
const AGENT = 'agent_rp';
const CH = 'ch_rp_shared';
const SECRET = 'plaintext-that-must-stay-with-the-owner';

type Any = any;

let client: MongoClient;
let db: Db;
let channelManager: ChannelManager;
let clock = 0;

function at(): string {
  clock += 1;
  return new Date(Date.UTC(2026, 11, 1, 10, 0, clock)).toISOString();
}

async function say(messageId: string, content: Message['content'], redacted = false): Promise<void> {
  await channelManager.saveMessage({
    messageId,
    channelId: CH,
    role: 'user',
    userId: OWNER,
    content,
    timestamp: at(),
  } as Message);
  if (redacted) await channelManager.toggleMessageRedaction(CH, messageId, true, OWNER);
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
  for (const col of ['channels', 'channel_messages', 'session_messages', 'workspaces', 'workspace_members', 'agents']) {
    await db.collection(col).deleteMany({});
  }
  await db.collection('workspaces').insertOne({ workspaceId: W, ownerId: OWNER, status: 'active', name: 'W' });
  await db.collection('workspace_members').insertOne({ workspaceId: W, userId: MEMBER, status: 'active' });
  await db.collection('agents').insertOne({ agentId: AGENT, workspaceId: W, name: 'Alice' });
  await db.collection('channels').insertOne({
    channelId: CH,
    userId: OWNER,
    agentId: AGENT,
    workspaceId: W,
    status: 'active',
    scope: 'shared',
    metadata: { name: 'Shared' },
    lastMessageAt: new Date().toISOString(),
  });
  channelManager = new ChannelManager(db, {} as Any);
  await say('msg_rp_1', { type: 'text', text: 'what is our stripe key?' });
  await say('msg_rp_2', { type: 'text', text: `the key is ${SECRET}` }, true);
});

describe('channel list preview', () => {
  const list = (userId: string) =>
    createListChannelsHandler(channelManager, async () => new Set(), async () => new Set())({ userId } as Any, { workspaceId: W }) as Promise<Any>;

  it('[MUW-AC-8] a member gets no plaintext of a redacted last message', async () => {
    const { channels } = await list(MEMBER);
    expect(channels.map((c: Any) => c.channelId)).toEqual([CH]);
    expect(JSON.stringify(channels)).not.toContain(SECRET);
  });

  it('[MUW-AC-8] the owner still gets the preview of their own redacted message', async () => {
    const { channels } = await list(OWNER);
    expect(channels[0].lastMessage.content).toContain(SECRET);
  });

  it('[MUW-AC-8] a member still gets the preview of a message that is not redacted', async () => {
    await say('msg_rp_3', { type: 'text', text: 'thanks, rotating it now' });
    const { channels } = await list(MEMBER);
    expect(channels[0].lastMessage.content).toBe('thanks, rotating it now');
  });
});

describe('agent conversation tools', () => {
  const hostPath = mkdtempSync(join(tmpdir(), 'redaction-paths-'));
  afterAll(() => rmSync(hostPath, { recursive: true, force: true }));
  const tool = (userId: string, name: string, params: Record<string, unknown>) =>
    handleConversationAction(
      {
        db,
        channelManager,
        workspaceService: { getWorkspace: async () => ({ workspaceId: W, volumeId: 'vol_rp' }) },
        volumeService: { getVolume: async () => ({ volumeId: 'vol_rp', hostPath }) },
      } as Any,
      name,
      params,
      { userId, agentId: AGENT, onlyWorkspaceId: W },
      AGENT,
      { currentWorkspaceId: W } as Any,
    ) as Promise<Any>;

  for (const [who, userId] of [['a member', MEMBER], ['the owner', OWNER]]) {
    it(`[MUW-AC-8] get_channel_messages gives the agent of ${who} the redacted placeholder, never the plaintext`, async () => {
      const data = await tool(userId, 'get_channel_messages', { channelId: CH });
      expect(data.messages.map((m: Any) => [m.messageId, m.content.text])).toEqual([
        ['msg_rp_2', '[redacted]'],
        ['msg_rp_1', 'what is our stripe key?'],
      ]);
      expect(JSON.stringify(data)).not.toContain(SECRET);
    });

    it(`[MUW-AC-8] get_channel_summary gives the agent of ${who} no plaintext of a redacted message`, async () => {
      const data = await tool(userId, 'get_channel_summary', { channelId: CH });
      expect(data.messageCount).toBe(2);
      expect(data.lastMessage.content).toBe('[redacted]');
      expect(JSON.stringify(data)).not.toContain(SECRET);
    });

    it(`[MUW-AC-8] list_channels gives the agent of ${who} the redacted placeholder as the preview`, async () => {
      const data = await tool(userId, 'list_channels', {});
      expect(data.channels.map((c: Any) => [c.channelId, c.lastMessage.content])).toEqual([[CH, '[redacted]']]);
    });
  }

  it('[MUW-AC-8] a redacted tool call reaches the agent as the mask of its secret', async () => {
    await say(
      'msg_rp_tool',
      { type: 'tool_execution', toolCallId: 'tc_x', toolName: 'app_set_secret', input: { key: 'STRIPE_KEY', value: SECRET }, status: 'completed' } as Any,
      true,
    );
    const data = await tool(OWNER, 'get_channel_messages', { channelId: CH, textOnly: false });
    expect(data.messages[0].content).toEqual({ type: 'text', text: `[redacted: ${maskSecret(SECRET)}]` });
    expect(JSON.stringify(data)).not.toContain(SECRET);
  });

  it('[MUW-AC-8] import_channel_attachment says a redacted file is redacted and does not import it', async () => {
    await say(
      'msg_rp_file',
      { type: 'file', url: 'https://x/uploads/f_abc.pdf', filename: 'keys.pdf', mimeType: 'application/pdf', size: 3 } as Any,
      true,
    );
    await expect(tool(MEMBER, 'import_channel_attachment', { channelId: CH, filename: 'keys.pdf' })).rejects.toThrow(
      'Attachment "keys.pdf" is redacted; only the conversation owner can un-redact it',
    );
  });
});

describe('text derived from the last messages', () => {
  afterEach(() => mock.restore());

  function nameGenerator() {
    const generateChannelName = mock(async (_ctx: Array<{ role: string; text: string }>) => 'Stripe key');
    spyOn(InternalLLMService.prototype, 'forUser').mockReturnValue({ generateChannelName } as Any);
    return generateChannelName;
  }

  it('[MUW-AC-8] the channel name is generated without the redacted text', async () => {
    const generateChannelName = nameGenerator();
    expect(await channelManager.autonameChannel(CH)).toBe('Stripe key');
    const context = JSON.stringify(generateChannelName.mock.calls[0][0]);
    expect(context).toContain('what is our stripe key?');
    expect(context).not.toContain(SECRET);
  });

  it('[MUW-AC-8] no name is generated when every recent text message is redacted', async () => {
    await channelManager.toggleMessageRedaction(CH, 'msg_rp_1', true, OWNER);
    const generateChannelName = nameGenerator();
    expect(await channelManager.autonameChannel(CH)).toBeNull();
    expect(generateChannelName).not.toHaveBeenCalled();
  });

  it('[MUW-AC-8] the suggested prompts are generated without the redacted text', async () => {
    const generateStructured = mock(async (_prompt: string) => '{"prompts": ["Rotate it", "Who used it?"]}');
    const llm = { perPerson: false, forUser: () => ({ generateStructured }) } as Any;

    expect(await new SuggestedPromptsService(channelManager, llm).generateForChannel(CH)).toEqual([
      'Rotate it',
      'Who used it?',
    ]);
    const prompt = generateStructured.mock.calls[0][0];
    expect(prompt).toContain('what is our stripe key?');
    expect(prompt).not.toContain(SECRET);
  });
});

describe('live broadcast of a tool that completes after its message was redacted', () => {
  const OUTPUT = `printed after the redaction: ${SECRET}`;
  const ATTACHMENT = { url: `https://x/uploads/${SECRET}.txt`, mime: 'text/plain', filename: 'dump.txt' };

  function subscriber(pubsub: PubSubService, sessionId: string) {
    const ws = { readyState: 1, send: mock((_payload: string) => {}) };
    pubsub.registerSession(sessionId, ws as Any);
    pubsub.subscribeSession(sessionId, `channel:${CH}`);
    return { ws, received: () => ws.send.mock.calls.map(([p]) => JSON.parse(p)) };
  }

  async function turn(redactMidTurn: boolean) {
    const pubsub = new PubSubService(db);
    const ownerTab = subscriber(pubsub, 'sess_owner');
    const memberTab = subscriber(pubsub, 'sess_member');
    pubsub.setSessionManager({
      getUserSessions: (userId: string) => (userId === OWNER ? [{ sessionId: 'sess_owner', ws: ownerTab.ws }] : []),
    } as Any);
    const broadcastToChannel = (channelId: string, event: Any, owner?: Any) =>
      pubsub.broadcastToTopic(`channel:${channelId}`, event, owner);

    const state = createStreamingState('msg_rp_turn');
    const helpers = createStreamingHelpers(state, { channelManager, channelId: CH, agentId: AGENT, broadcastToChannel, announceUnread: async () => {} });
    let completion: Promise<void> = Promise.resolve();
    const streamHelpers = {
      ...helpers,
      completeToolMessage: (data: Any) => (completion = helpers.completeToolMessage(data)),
    } as Any;
    const ctx = { channelManager, broadcastToChannel, maybeAutonameChannel: async () => {} } as Any;
    const stream = (message: Any) => handleStreamEvent(ctx, { message } as Any, CH, state, streamHelpers, null);

    await stream({ type: 'tool_start', toolId: 'tc_rp', toolName: 'ssh_exec', input: { command: 'cat .env' } });
    const messageId = state.activeToolCalls.get('tc_rp')!.messageId;
    if (redactMidTurn) await channelManager.toggleMessageRedaction(CH, messageId, true, OWNER);
    ownerTab.ws.send.mockClear();
    memberTab.ws.send.mockClear();

    await stream({ type: 'tool_complete', toolId: 'tc_rp', status: 'completed', output: OUTPUT, duration: 3, attachments: [ATTACHMENT] });
    await completion;
    return { messageId, owner: ownerTab.received(), member: memberTab.received() };
  }

  it('[MUW-AC-8] a second subscriber gets the completion of a redacted tool without its output, attachments or input', async () => {
    const { messageId, member } = await turn(true);
    expect(member.map((e: Any) => [e.type, e.chunkType, e.messageId ?? e.message?.messageId])).toEqual([
      ['message_chunk', 'tool_call_complete', messageId],
      ['message', undefined, messageId],
    ]);
    expect(member[0].toolStatus).toBe('completed');
    expect(member[1].message.redacted).toBe(true);
    expect(JSON.stringify(member)).not.toContain(SECRET);
    expect(JSON.stringify(member)).not.toContain('cat .env');
  });

  it('[MUW-AC-8] the owner gets the completion of their redacted tool in full', async () => {
    const { owner } = await turn(true);
    expect(owner[0].toolOutput).toBe(OUTPUT);
    expect(owner[0].attachments).toEqual([ATTACHMENT]);
    expect(owner[1].message.content).toMatchObject({ input: { command: 'cat .env' }, output: OUTPUT, status: 'completed' });
  });

  it('[MUW-AC-8] a tool that was never redacted reaches every subscriber in full', async () => {
    const { member } = await turn(false);
    expect(member[0].toolOutput).toBe(OUTPUT);
    expect(member[0].attachments).toEqual([ATTACHMENT]);
    expect(member[1].message.content).toMatchObject({ input: { command: 'cat .env' }, output: OUTPUT, status: 'completed' });
  });
});
