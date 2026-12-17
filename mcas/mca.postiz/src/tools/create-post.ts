import type { ToolConfig } from '@teros/mca-sdk';
import { PostizError } from '../lib/errors';
import { type PostizConfig, postizFetch } from '../lib/postiz-client';
import { knownChannelNetworks, rememberChannelNetworks, resolveConfig } from './_config';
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
  settings?: Record<string, unknown>;
}

export interface CreatePostOutput {
  created: boolean;
  post: unknown;
}

/** @spec PZSET-REQ-1 PZSET-REQ-2 PZSET-REQ-3 PZSET-REQ-4 PZSET-REQ-5 */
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
      settings: {
        type: 'object',
        additionalProperties: true,
        description:
          'Network settings, e.g. { "who_can_reply_post": "everyone" } for X. Allowed fields and the required ones come from get-integration-settings; some networks (Instagram, TikTok, YouTube, Reddit...) reject a post without theirs. They apply to every channel of the call, so use one call per network when you pass settings. The network (__type) is filled from the channel, and X allows replies from everyone unless you say otherwise.',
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

    const settings = normalizeSettings(args.settings);

    const config = await resolveConfig(context);
    const networks = await resolveNetworks(channels, config, context.signal, true);
    if (settings && networks && new Set(networks).size > 1) {
      throw new PostizError(
        'BAD_REQUEST',
        `settings belong to one network, but these channels are on ${[...new Set(networks)].join(', ')}. Make one create-post call per network.`,
      );
    }

    const body = {
      type,
      shortLink: args.shortLink === true,
      date,
      tags: Array.isArray(args.tags) ? args.tags : [],
      posts: channels.map((id, i) => {
        const postSettings = postSettingsFor(networks?.[i], settings);
        return {
          integration: { id },
          value: [{ content: content ?? '', image: media }],
          ...(postSettings ? { settings: postSettings } : {}),
          ...(args.group ? { group: args.group } : {}),
        };
      }),
    };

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

/** Settings are an object or absent; anything else never reached Postiz before and hid the mistake. */
function normalizeSettings(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new PostizError('BAD_REQUEST', 'settings must be an object, e.g. { "who_can_reply_post": "everyone" }');
  }
  return raw as Record<string, unknown>;
}

/** The network ("x", "linkedin"...) of each channel id, in the same order. */
async function resolveNetworks(
  ids: string[],
  config: PostizConfig,
  signal: AbortSignal | undefined,
  mayFetch: boolean,
): Promise<string[] | undefined> {
  const known = knownChannelNetworks(config);
  if (known && ids.every((id) => known.has(id))) return ids.map((id) => networkOf(known, id));
  if (!mayFetch) return known ? ids.map((id) => networkOf(known, id)) : undefined;

  let raw: Array<{ id: string; identifier: string }>;
  try {
    raw = await postizFetch<Array<{ id: string; identifier: string }>>('/public/v1/integrations', {
      config,
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    return undefined;
  }
  const list = Array.isArray(raw) ? raw : [];
  rememberChannelNetworks(config, list);
  const byId = new Map(list.map((c) => [c.id, c.identifier]));
  return ids.map((id) => networkOf(byId, id));
}

function networkOf(byId: Map<string, string>, id: string): string {
  const network = byId.get(id);
  if (!network) {
    throw new PostizError('BAD_REQUEST', `channel "${id}" is not connected in Postiz — get the ids from list-channels`);
  }
  return network;
}

function postSettingsFor(
  network: string | undefined,
  settings: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!network) return undefined;
  if (settings) return networkSettings(network, settings);
  return network === 'x' ? networkSettings(network, undefined) : undefined;
}

/** Postiz picks the settings schema by `__type`; X also requires who can reply, except in articles. */
function networkSettings(
  network: string,
  settings: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(settings ?? {}), __type: network };
  if (network === 'x' && out.post_type !== 'article') out.who_can_reply_post ??= 'everyone';
  return out;
}
