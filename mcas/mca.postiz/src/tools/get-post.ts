import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface GetPostOutput {
  post: unknown;
}

export const getPost: ToolConfig<{ id: string }, GetPostOutput> = {
  description:
    'Get one Postiz post with its full chain (the per-channel copies of a multi-channel post). Returns { post } or a NOT_FOUND error.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Post id (from list-posts or create-post).' },
    },
    required: ['id'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const id = requireNonEmpty(args.id, 'id');
    const config = await resolveConfig(context);
    const raw = await postizFetch<unknown>(`/public/v1/posts/${encodeURIComponent(id)}`, {
      config,
      signal: context.signal,
    });
    return { post: raw };
  },
};
