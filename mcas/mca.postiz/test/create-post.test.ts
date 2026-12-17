import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { ToolContext } from '@teros/mca-sdk';
import { createPost } from '../src/tools/create-post';
import { listChannels } from '../src/tools/list-channels';

const CHANNELS = [
  { id: 'ch_x', identifier: 'x' },
  { id: 'ch_in', identifier: 'linkedin' },
];
const originalFetch = globalThis.fetch;
// biome-ignore lint/suspicious/noExplicitAny: test assertion helper
let posted: any[];
let requests: number;
let getRequests: number;
let getReply: { status: number; body: unknown } | undefined;
let postReply: { status: number; body: unknown } | undefined;

beforeEach(() => {
  posted = [];
  requests = 0;
  getRequests = 0;
  getReply = undefined;
  postReply = undefined;
  // biome-ignore lint/suspicious/noExplicitAny: monkey-patch fetch
  (globalThis as any).fetch = async (_url: unknown, init?: RequestInit) => {
    requests++;
    if (init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)));
      if (postReply) return Response.json(postReply.body, { status: postReply.status });
      return Response.json([{ postId: 'p1' }]);
    }
    getRequests++;
    if (getReply) return Response.json(getReply.body, { status: getReply.status });
    return Response.json(CHANNELS);
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const contextFor = (key: string) =>
  ({ getUserSecrets: async () => ({ POSTIZ_API_KEY: key }) }) as unknown as ToolContext;
const create = (args: Record<string, unknown>, context: ToolContext) =>
  createPost.handler(
    { type: 'schedule', date: '2026-12-20T09:00:00.000Z', content: 'hi', channels: ['ch_x'], ...args } as never,
    context,
  );

describe('create-post settings', () => {
  it('[PZSET-AC-1] sends the settings, and refuses what is not an object', async () => {
    const context = contextFor('key-ac1');
    await create({ settings: { who_can_reply_post: 'following' } }, context);
    expect(posted[0].posts[0].settings).toEqual({ __type: 'x', who_can_reply_post: 'following' });

    requests = 0;
    await expect(create({ settings: [{ who_can_reply_post: 'everyone' }] }, context)).rejects.toThrow(
      'must be an object',
    );
    expect(requests).toBe(0);
  });

  it('[PZSET-AC-2] takes the network from each channel', async () => {
    const context = contextFor('key-ac2');
    await create({ channels: ['ch_in'], settings: { __type: 'x', title: 'T' } }, context);
    expect(posted[0].posts[0].settings).toEqual({ __type: 'linkedin', title: 'T' });

    await create({ channels: ['ch_x'], settings: { __type: 'linkedin' } }, context);
    expect(posted[1].posts[0].settings.__type).toBe('x');

    await expect(create({ channels: ['nope'], settings: { __type: 'linkedin' } }, context)).rejects.toThrow(
      '"nope" is not connected',
    );
    expect(posted).toHaveLength(2);
  });

  it('[PZSET-AC-3] lets everyone reply on X by default, except in articles', async () => {
    const context = contextFor('key-ac3');
    await listChannels.handler({}, context);
    requests = 0;
    getRequests = 0;

    await create({}, context);
    expect(getRequests).toBe(0);
    expect(posted[0].posts[0].settings).toEqual({ __type: 'x', who_can_reply_post: 'everyone' });

    await create({ settings: { post_type: 'article', article_title: 'T', article_status: 'draft' } }, context);
    expect(posted[1].posts[0].settings).not.toHaveProperty('who_can_reply_post');
  });

  it('[PZSET-AC-4] refuses settings for two networks in one call', async () => {
    const context = contextFor('key-ac4');
    await expect(
      create({ channels: ['ch_x', 'ch_in'], settings: { who_can_reply_post: 'everyone' } }, context),
    ).rejects.toThrow('x, linkedin');
    expect(posted).toHaveLength(0);
  });

  it('[PZSET-AC-5] sends no settings and no integrations request for a network that needs none', async () => {
    const context = contextFor('key-ac5');
    await create({ channels: ['ch_in'] }, context);
    expect(getRequests).toBe(1);
    expect(requests).toBe(2);
    expect(posted[0].posts[0]).not.toHaveProperty('settings');

    const primed = contextFor('key-ac5-primed');
    await listChannels.handler({}, primed);
    requests = 0;
    getRequests = 0;
    await create({ channels: ['ch_in'] }, primed);
    expect(getRequests).toBe(0);
    expect(requests).toBe(1);
    expect(posted[1].posts[0]).not.toHaveProperty('settings');
  });

  it('[PZSET-AC-3] lets everyone reply on X by default with a cold channel cache', async () => {
    const context = contextFor('key-ac3-cold');
    await create({}, context);
    expect(posted[0].posts[0].settings).toEqual({ __type: 'x', who_can_reply_post: 'everyone' });
  });

  it('[PZSET-AC-6] posts without settings when the integrations list cannot be read', async () => {
    const context = contextFor('key-ac6');
    getReply = { status: 404, body: { message: 'not found' } };
    await create({ channels: ['ch_in'], settings: { who_can_reply_post: 'everyone' } }, context);
    expect(posted[0].posts[0]).not.toHaveProperty('settings');

    const xContext = contextFor('key-ac6-x');
    postReply = { status: 400, body: { message: 'who_can_reply_post must be one of the following values' } };
    await expect(create({ settings: { post_type: 'article' } }, xContext)).rejects.toThrow('who_can_reply_post');
  });
});
