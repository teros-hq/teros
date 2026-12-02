import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface GetAnalyticsOutput {
  analytics: unknown;
}

export const getAnalytics: ToolConfig<
  { integrationId?: string; postId?: string; date?: string },
  GetAnalyticsOutput
> = {
  description:
    'Get analytics for a channel (integration) or a single post: followers, likes, comments, clicks… Pass exactly one of integrationId or postId. Returns { analytics }.',
  parameters: {
    type: 'object',
    properties: {
      integrationId: {
        type: 'string',
        description: 'Channel id (from list-channels) — channel analytics.',
      },
      postId: {
        type: 'string',
        description: 'Post id (from list-posts) — post analytics.',
      },
      date: {
        type: 'string',
        description: 'Day to query as YYYYMMDD (default: today).',
      },
    },
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const integrationId = args.integrationId ? requireNonEmpty(args.integrationId, 'integrationId') : undefined;
    const postId = args.postId ? requireNonEmpty(args.postId, 'postId') : undefined;
    if (!integrationId === !postId) {
      throw new Error('[BAD_REQUEST] Pass exactly one of integrationId or postId');
    }
    const date = normalizeDate(args.date);
    const config = await resolveConfig(context);
    const path = postId
      ? `/public/v1/analytics/post/${encodeURIComponent(postId)}`
      : `/public/v1/analytics/${encodeURIComponent(integrationId!)}`;
    const analytics = await postizFetch<unknown>(path, {
      config,
      query: { date },
      signal: context.signal,
    });
    return { analytics };
  },
};

function normalizeDate(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') {
    // Today as YYYYMMDD in UTC.
    const now = new Date();
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    return `${y}${m}${d}`;
  }
  const s = requireNonEmpty(raw, 'date');
  if (!/^\d{8}$/.test(s)) {
    throw new Error('[BAD_REQUEST] date must be YYYYMMDD (e.g. "20261201")');
  }
  return s;
}
