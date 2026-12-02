import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface UploadMediaFromUrlOutput {
  media: unknown;
}

export const uploadMediaFromUrl: ToolConfig<
  { url: string; adjust?: boolean },
  UploadMediaFromUrlOutput
> = {
  description:
    'Upload media to the Postiz library from a public URL — Postiz fetches the file server-side (no local download needed). Returns the created media entry ({ id, name, path, ... }). Poll media-status until the media is ready before posting.',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'Public URL of the image/video to upload (https, public — Postiz fetches it).',
      },
      adjust: {
        type: 'boolean',
        description: 'Let Postiz adjust/normalize the media (default false).',
      },
    },
    required: ['url'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: false,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const url = requireNonEmpty(args.url, 'url');
    if (!/^https?:\/\//i.test(url)) {
      throw new Error('[BAD_REQUEST] url must be an http(s) URL');
    }
    const config = await resolveConfig(context);
    const media = await postizFetch<unknown>('/public/v1/upload-from-url', {
      config,
      method: 'POST',
      body: { url, adjust: args.adjust === true ? 'true' : 'false' },
      signal: context.signal,
    });
    return { media };
  },
};
