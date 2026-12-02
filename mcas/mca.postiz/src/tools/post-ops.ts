import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { optionalString, requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface FindSlotOutput {
  date: string | null;
}

export const findSlot: ToolConfig<{ integrationId: string }, FindSlotOutput> = {
  description:
    'Get the next free publishing slot for one channel (honoring the daily posting limits and slot spacing). Returns { date } — an ISO datetime, or null when nothing is queued.',
  parameters: {
    type: 'object',
    properties: {
      integrationId: {
        type: 'string',
        description: 'Channel id to find the slot for (from list-channels). Required.',
      },
    },
    required: ['integrationId'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const integrationId = requireNonEmpty(args.integrationId, 'integrationId');
    const config = await resolveConfig(context);
    const path = `/public/v1/find-slot/${encodeURIComponent(integrationId)}`;
    const raw = await postizFetch<{ date?: unknown }>(path, {
      config,
      signal: context.signal,
    });
    return { date: typeof raw?.date === 'string' ? raw.date : null };
  },
};

export const deletePost: ToolConfig<{ id?: string; group?: string }, unknown> = {
  description:
    'Delete a Postiz post — pass either id (the whole group of a multi-channel post is removed) or group (delete every post of a group). Returns the deleted rows.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Post id to delete (its whole group goes with it).' },
      group: { type: 'string', description: 'Group id to delete every post of.' },
    },
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const id = optionalString(args.id, 'id');
    const group = optionalString(args.group, 'group');
    if (!id && !group) {
      throw new PostizBadRequest('Provide id or group to delete');
    }
    const config = await resolveConfig(context);
    const path = group
      ? `/public/v1/posts/group/${encodeURIComponent(group)}`
      : `/public/v1/posts/${encodeURIComponent(id!)}`;
    return postizFetch<unknown>(path, { config, method: 'DELETE', signal: context.signal });
  },
};

/** Local alias so this file does not import errors just for one throw. */
class PostizBadRequest extends Error {
  constructor(message: string) {
    super(`[BAD_REQUEST] ${message}`);
    this.name = 'PostizError';
  }
}
