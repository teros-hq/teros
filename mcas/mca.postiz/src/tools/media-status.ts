import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface MediaStatusOutput {
  status: unknown;
}

export const mediaStatus: ToolConfig<{ id: string }, MediaStatusOutput> = {
  description:
    'Get the processing status of an uploaded media item ("uploaded" → "processing" → "ready"/"error"). Returns the raw status object.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Media id (from upload-media / upload-media-from-url / list-media).' },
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
    const status = await postizFetch<unknown>(
      `/public/v1/media/${encodeURIComponent(id)}/status`,
      { config, signal: context.signal },
    );
    return { status };
  },
};
