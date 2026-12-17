/**
 * Unit — channel mutation authz (TER-457)
 *
 * `channel.reopen` gates on three checks: the channel must exist
 * (CHANNEL_NOT_FOUND), the caller must be able to access it (UNAUTHORIZED),
 * and a read member cannot reopen a conversation they did not create
 * (READ_ONLY_MEMBER, MUW-REQ-33). A regression letting an outsider or a reader
 * reopen someone else's channel would alter conversations. This asserts the
 * gates, plus that the mutation runs once access is granted.
 */

import { describe, expect, it, mock } from 'bun:test';
import { createReopenChannelHandler } from '../../../packages/backend/src/handlers/domains/channel/reopen';
import { ChannelManager } from '../../../packages/backend/src/services/channel-manager';
import { InMemoryDb } from '../../../packages/backend/tests/unit/_in-memory-db';

const CH = 'ch_1';

const WS = 'work_1';
const CREATOR = 'u_creator';
const WRITER = 'u_writer';
const READER = 'u_reader';

function workspaceDb() {
  const db = new InMemoryDb();
  db.seed('workspaces', [{ workspaceId: WS, ownerId: 'u_owner', status: 'active' }]);
  db.seed('workspace_members', [
    { workspaceId: WS, userId: CREATOR, role: 'read', status: 'active' },
    { workspaceId: WS, userId: WRITER, role: 'write', status: 'active' },
    { workspaceId: WS, userId: READER, role: 'read', status: 'active' },
  ]);
  return db;
}

function chMgr(over: Record<string, unknown> = {}) {
  const cm: any = {
    db: workspaceDb(),
    getChannel: async () => ({ channelId: CH, agentId: 'agent_1', userId: CREATOR, status: 'closed', metadata: {}, createdAt: 1, updatedAt: 1, workspaceId: WS }),
    canAccessChannel: async () => true,
    reopenChannel: mock(async () => undefined),
    enrichChannel: async (c: any) => c,
    ...over,
  };
  cm.isReadOnlyInChannel = ChannelManager.prototype.isReadOnlyInChannel.bind(cm);
  return cm;
}
const sessions = { getUserSessions: () => [] } as any;

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'NO_THROW';
  } catch (e) {
    return (e as { code?: string }).code ?? 'NO_CODE';
  }
}

const HANDLERS: Array<[string, (cm: any) => (ctx: any, data: any) => Promise<unknown>]> = [
  ['channel.reopen', (cm) => createReopenChannelHandler(cm, sessions)],
];

describe('channel mutation authz', () => {
  for (const [name, build] of HANDLERS) {
    it(`${name}: CHANNEL_NOT_FOUND when the channel does not exist`, async () => {
      const handler = build(chMgr({ getChannel: async () => null }));
      const code = await codeOf(() => handler({ userId: 'u1' }, { channelId: CH, isPrivate: true }));
      expect(code).toBe('CHANNEL_NOT_FOUND');
    });

    it(`${name}: UNAUTHORIZED when the caller cannot access the channel`, async () => {
      const handler = build(chMgr({ canAccessChannel: async () => false }));
      const code = await codeOf(() => handler({ userId: 'outsider' }, { channelId: CH, isPrivate: true }));
      expect(code).toBe('UNAUTHORIZED');
    });
  }

  for (const [who, userId] of [
    ['a write member', WRITER],
    ['the creator, even as a read member', CREATOR],
  ]) {
    it(`reopen: ${who} reopens the channel once access is granted`, async () => {
      const cm = chMgr();
      const handler = createReopenChannelHandler(cm, sessions);
      const res: any = await handler({ userId }, { channelId: CH });
      expect(cm.reopenChannel).toHaveBeenCalledWith(CH);
      expect(res).toEqual({ channelId: CH, status: 'active' });
    });
  }

  it('reopen: READ_ONLY_MEMBER when a read member reopens a conversation they did not create (MUW-REQ-33)', async () => {
    const cm = chMgr();
    const handler = createReopenChannelHandler(cm, sessions);
    const code = await codeOf(() => handler({ userId: READER }, { channelId: CH }));
    expect(code).toBe('READ_ONLY_MEMBER');
    expect(cm.reopenChannel).not.toHaveBeenCalled();
  });
});
