import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireIsoDate, requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface MediaRef {
  id: string;
  path: string;
}

interface CreatePostArgs {
  type: 'draft' | 'schedule' | 'now';
  channels: string[];
  content?: string;
  media?: MediaRef[];
  date?: string;
  shortLink?: boolean;
  group?: string;
  tags?: Array<{ value: string; label: string }>;
}

export interface CreatePostOutput {
  created: boolean;
  post: unknown;
}

export const createPost: ToolConfig<CreatePostArgs, CreatePostOutput> = {
  description:
    'Create a Postiz post for one or more connected channels: save it as a draft, schedule it at a date, or publish it now. The same content (and optional media) goes to every channel. Returns { created, post } with the post id. Media must be uploaded first (upload-media or upload-media-from-url) and referenced with both id and path.',
  parameters: {
    type: 'object',
    properties: {
      type: {
        type: 'string',
        enum: ['draft', 'schedule', 'now'],
        description:
          '"draft" saves it without a date; "schedule" queues it at "date"; "now" publishes immediately (date = now).',
      },
      channels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Channel ids to publish to (from list-channels), e.g. ["cm8x..."].',
      },
      content: {
        type: 'string',
        description: 'Post text. Required unless media is provided (image-only posts are allowed).',
      },
      media: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'Media id (from upload-media / list-media).' },
            path: { type: 'string', description: 'Media path (from upload-media / list-media).' },
          },
          required: ['id', 'path'],
        },
        description: 'Optional media to attach (same media to every channel).',
      },
      date: {
        type: 'string',
        description:
          'Publish date (ISO 8601). Required for "schedule"; for "now"/"draft" it is filled automatically.',
      },
      shortLink: {
        type: 'boolean',
        description: 'Shorten the links of the content (default false).',
      },
      group: {
        type: 'string',
        description: 'Optional group id to link the per-channel posts (from list-groups).',
      },
      tags: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            value: { type: 'string', description: 'Tag value.' },
            label: { type: 'string', description: 'Tag label.' },
          },
          required: ['value', 'label'],
        },
        description: 'Optional tags for the dashboard.',
      },
    },
    required: ['type', 'channels'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: false,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const type = args.type;
    if (type !== 'draft' && type !== 'schedule' && type !== 'now') {
      throw new Error('[BAD_REQUEST] type must be "draft", "schedule" or "now"');
    }
    if (!Array.isArray(args.channels) || args.channels.length === 0) {
      throw new Error('[BAD_REQUEST] channels must be a non-empty array of channel ids');
    }
    const channels = args.channels.map((c, i) => requireNonEmpty(c, `channels[${i}]`));

    const content = typeof args.content === 'string' ? sanitizeContent(args.content) : undefined;
    const media = normalizeMedia(args.media);
    if ((!content || content.trim() === '') && media.length === 0) {
      throw new Error('[BAD_REQUEST] Provide content or media — a post needs at least one of them');
    }

    let date: string;
    if (type === 'schedule') {
      date = requireIsoDate(args.date, 'date');
    } else {
      // "now" publishes at the current time; a draft keeps a placeholder date
      // (Postiz requires IsDateString on CreatePostDto.date).
      date = args.date ? requireIsoDate(args.date, 'date') : new Date().toISOString();
    }

    const body = {
      type,
      shortLink: args.shortLink === true,
      date,
      tags: Array.isArray(args.tags) ? args.tags : [],
      posts: channels.map((id) => ({
        integration: { id },
        value: [{ content: content ?? '', image: media }],
        ...(args.group ? { group: args.group } : {}),
      })),
    };

    const config = await resolveConfig(context);
    const post = await postizFetch<unknown>('/public/v1/posts', {
      config,
      method: 'POST',
      body,
      signal: context.signal,
    });
    return { created: true, post };
  },
};

/** Postiz sanitizes content server-side (sanitizePostContent); trim here only. */
function sanitizeContent(raw: string): string {
  return raw.trim();
}

/** Validate the media refs — every entry needs a non-empty id and path. */
function normalizeMedia(raw: unknown): MediaRef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('[BAD_REQUEST] media must be an array of { id, path }');
  return raw.map((m, i) => {
    const id = requireNonEmpty((m as MediaRef)?.id, `media[${i}].id`);
    const path = requireNonEmpty((m as MediaRef)?.path, `media[${i}].path`);
    return { id, path };
  });
}
