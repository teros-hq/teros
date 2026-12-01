import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { optionalInt } from '../lib/validation';

const VERSION = '1.0.0';

export interface GetNotificationsOutput {
  notifications: unknown[];
}

export const getNotifications: ToolConfig<{ page?: number }, GetNotificationsOutput> = {
  description:
    'List the notifications of the Postiz organization (failed posts, channel issues, …), one page at a time. Returns { notifications: [...] }.',
  parameters: {
    type: 'object',
    properties: {
      page: { type: 'number', description: 'Page number, 0-based (default 0).' },
    },
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const page = optionalInt(args.page, 'page', 0, 10_000) ?? 0;
    const config = await resolveConfig(context);
    const raw = await postizFetch<unknown>('/public/v1/notifications', {
      config,
      query: { page },
      signal: context.signal,
    });
    const list = Array.isArray(raw) ? raw : Array.isArray((raw as any)?.notifications) ? (raw as any).notifications : [];
    return { notifications: list };
  },
};
