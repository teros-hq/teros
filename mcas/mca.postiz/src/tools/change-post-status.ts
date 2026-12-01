import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface ChangePostStatusOutput {
  ok: boolean;
  result: unknown;
}

export const changePostStatus: ToolConfig<
  { id: string; status: 'draft' | 'schedule' },
  ChangePostStatusOutput
> = {
  description:
    'Move a Postiz post between draft and schedule ("schedule" makes a draft go live at its date). Returns { ok, result }.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Post id (from list-posts).' },
      status: {
        type: 'string',
        enum: ['draft', 'schedule'],
        description: 'Target state: "draft" takes it off the calendar, "schedule" queues it.',
      },
    },
    required: ['id', 'status'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: false,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const id = requireNonEmpty(args.id, 'id');
    if (args.status !== 'draft' && args.status !== 'schedule') {
      throw new Error('[BAD_REQUEST] status must be "draft" or "schedule"');
    }
    const config = await resolveConfig(context);
    const result = await postizFetch<unknown>(
      `/public/v1/posts/${encodeURIComponent(id)}/status`,
      { config, method: 'PUT', body: { status: args.status }, signal: context.signal },
    );
    return { ok: true, result };
  },
};
