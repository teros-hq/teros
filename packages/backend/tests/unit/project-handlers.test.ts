/**
 * Unit tests — project.set-channel-project
 *
 * TER-509: cross-workspace authz. A user must not relink a channel they do not
 * own, nor link a channel to a project they cannot reach; the channel write
 * never happens in a refused case.
 *
 * Since the unified task tree (UTT-REQ-1) a project is a project node of the
 * channel's own workspace tree: a project node of another workspace is not
 * found, and the old `projects` collection is not read.
 *
 * No real MongoDB — the Db mock is faithful to canAccessWorkspace (workspaces
 * owner, workspace_members membership) and to findProjectNode
 * (todo_nodes { workspaceId, nodeId, kind: 'project' }).
 */

import { describe, expect, it, mock } from 'bun:test';
import type { WsHandlerContext } from '@teros/shared';
import { createSetChannelProjectHandler } from '../../src/handlers/domains/project/set-channel-project';

const USER_ALICE = 'user_alice';
const USER_BOB = 'user_bob';
const WORKSPACE_ALICE = 'work_alice';
const WORKSPACE_BOB = 'work_bob';
const PROJECT_ALICE = 'proj_alice';
const PROJECT_BOB = 'proj_bob';
const CHANNEL_ALICE = 'ch_alice';
const CHANNEL_BOB = 'ch_bob';

function ctx(userId: string): WsHandlerContext {
  return { userId, connectionId: 'conn_test', sessionId: 'sess_test' } as WsHandlerContext;
}

const NODES = [
  { workspaceId: WORKSPACE_ALICE, nodeId: PROJECT_ALICE, kind: 'project', text: 'Alice project' },
  { workspaceId: WORKSPACE_BOB, nodeId: PROJECT_BOB, kind: 'project', text: 'Bob project' },
  { workspaceId: WORKSPACE_ALICE, nodeId: 'tn_group', kind: 'group', text: 'A group' },
];

function makeDb(channelsUpdateOne = mock(async () => ({ matchedCount: 1, modifiedCount: 1 }))) {
  const read = mock((name: string) => name);
  const collection = (name: string) => {
    read(name);
    const collections: Record<string, any> = {
      workspaces: {
        findOne: async (filter: any) => {
          if (filter.workspaceId === WORKSPACE_ALICE) return { workspaceId: WORKSPACE_ALICE, ownerId: USER_ALICE, status: 'active' };
          if (filter.workspaceId === WORKSPACE_BOB) return { workspaceId: WORKSPACE_BOB, ownerId: USER_BOB, status: 'active' };
          return null;
        },
      },
      workspace_members: {
        findOne: async () => null,
        find: () => ({ toArray: async () => [] }),
      },
      channels: {
        findOne: async (filter: any) => {
          if (filter.channelId === CHANNEL_ALICE) return { channelId: CHANNEL_ALICE, userId: USER_ALICE, workspaceId: WORKSPACE_ALICE };
          if (filter.channelId === CHANNEL_BOB) return { channelId: CHANNEL_BOB, userId: USER_BOB, workspaceId: WORKSPACE_BOB };
          return null;
        },
        updateOne: channelsUpdateOne,
      },
      todo_nodes: {
        findOne: async (filter: any) =>
          NODES.find((n) => n.workspaceId === filter.workspaceId && n.nodeId === filter.nodeId && n.kind === filter.kind) ?? null,
      },
    };
    return collections[name] ?? { findOne: async () => null };
  };
  return { db: { collection } as any, read };
}

describe('project.set-channel-project handler', () => {
  it('FORBIDDEN: cannot reassign a channel owned by another user', async () => {
    const channelsUpdateOne = mock(async () => ({ matchedCount: 1, modifiedCount: 1 }));
    const handler = createSetChannelProjectHandler(makeDb(channelsUpdateOne).db);

    await expect(
      handler(ctx(USER_ALICE), { channelId: CHANNEL_BOB, projectId: PROJECT_ALICE }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(channelsUpdateOne).not.toHaveBeenCalled();
  });

  it("PROJECT_NOT_FOUND: a project node of another workspace is not the channel's project", async () => {
    const channelsUpdateOne = mock(async () => ({ matchedCount: 1, modifiedCount: 1 }));
    const handler = createSetChannelProjectHandler(makeDb(channelsUpdateOne).db);

    await expect(
      handler(ctx(USER_ALICE), { channelId: CHANNEL_ALICE, projectId: PROJECT_BOB }),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    // A node that is not a project is not one either.
    await expect(
      handler(ctx(USER_ALICE), { channelId: CHANNEL_ALICE, projectId: 'tn_group' }),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    expect(channelsUpdateOne).not.toHaveBeenCalled();
  });

  it('CHANNEL_NOT_FOUND: unknown channel is rejected before any write', async () => {
    const channelsUpdateOne = mock(async () => ({ matchedCount: 0, modifiedCount: 0 }));
    const handler = createSetChannelProjectHandler(makeDb(channelsUpdateOne).db);

    await expect(
      handler(ctx(USER_ALICE), { channelId: 'ch_ghost', projectId: PROJECT_ALICE }),
    ).rejects.toMatchObject({ code: 'CHANNEL_NOT_FOUND' });
    expect(channelsUpdateOne).not.toHaveBeenCalled();
  });

  it('[UTT-AC-1] happy: owner links own channel to a project node of its workspace, without reading the old projects collection', async () => {
    const channelsUpdateOne = mock(async () => ({ matchedCount: 1, modifiedCount: 1 }));
    const { db, read } = makeDb(channelsUpdateOne);
    const handler = createSetChannelProjectHandler(db);

    const result = await handler(ctx(USER_ALICE), { channelId: CHANNEL_ALICE, projectId: PROJECT_ALICE });

    expect(result).toEqual({ ok: true });
    expect(channelsUpdateOne).toHaveBeenCalledWith({ channelId: CHANNEL_ALICE }, { $set: { projectId: PROJECT_ALICE } });
    expect(read.mock.calls.map((c) => c[0])).not.toContain('projects');
  });

  it('happy: owner disassociates own channel (no projectId) without a project lookup', async () => {
    const channelsUpdateOne = mock(async () => ({ matchedCount: 1, modifiedCount: 1 }));
    const { db, read } = makeDb(channelsUpdateOne);
    const handler = createSetChannelProjectHandler(db);

    const result = await handler(ctx(USER_ALICE), { channelId: CHANNEL_ALICE, projectId: null });

    expect(result).toEqual({ ok: true });
    expect(read.mock.calls.map((c) => c[0])).not.toContain('todo_nodes');
    expect(channelsUpdateOne).toHaveBeenCalledWith({ channelId: CHANNEL_ALICE }, { $unset: { projectId: '' } });
  });
});
