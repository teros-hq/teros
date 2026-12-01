import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { optionalString, requireIsoDate } from '../lib/validation';

const VERSION = '1.0.0';

export interface ListPostsOutput {
  posts: unknown[];
}

export const listPosts: ToolConfig<
  { startDate: string; endDate: string; customer?: string },
  ListPostsOutput
> = {
  description:
    'List posts of the Postiz organization between two dates (inclusive, full ISO datetimes). Returns { posts: [...] } — each post carries id, content, date, state and integration info.',
  parameters: {
    type: 'object',
    properties: {
      startDate: {
        type: 'string',
        description: 'Start of the range (ISO 8601, e.g. "2026-12-01T00:00:00.000Z").',
      },
      endDate: {
        type: 'string',
        description: 'End of the range (ISO 8601, e.g. "2026-12-31T23:59:59.999Z").',
      },
      customer: {
        type: 'string',
        description: 'Optional customer group id to filter by (from list-groups).',
      },
    },
    required: ['startDate', 'endDate'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const startDate = requireIsoDate(args.startDate, 'startDate');
    const endDate = requireIsoDate(args.endDate, 'endDate');
    const customer = optionalString(args.customer, 'customer');
    const config = await resolveConfig(context);
    const raw = await postizFetch<{ posts?: unknown[] }>('/public/v1/posts', {
      config,
      query: { startDate, endDate, customer },
      signal: context.signal,
    });
    return { posts: Array.isArray(raw?.posts) ? raw.posts : [] };
  },
};
