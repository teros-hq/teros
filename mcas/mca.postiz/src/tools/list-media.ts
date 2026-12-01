import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { optionalInt, optionalString } from '../lib/validation';

const VERSION = '1.0.0';

interface RawMedia {
  id: string;
  name: string;
  originalName?: string | null;
  path: string;
  createdAt?: string;
}

export interface ListMediaOutput {
  pages: number;
  total: number;
  media: Array<{
    id: string;
    name: string;
    originalName: string | null;
    path: string;
    createdAt: string | null;
  }>;
}

export const listMedia: ToolConfig<{ page?: number; search?: string }, ListMediaOutput> = {
  description:
    'List the media library of the Postiz organization (images/videos already uploaded), one page at a time. Returns { pages, total, media: [{ id, name, originalName, path, createdAt }] }.',
  parameters: {
    type: 'object',
    properties: {
      page: { type: 'number', description: 'Page number, 1-based (default 1).' },
      search: { type: 'string', description: 'Optional name search.' },
    },
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const page = optionalInt(args.page, 'page', 1, 10_000) ?? 1;
    const search = optionalString(args.search, 'search');
    const config = await resolveConfig(context);
    const raw = await postizFetch<{ pages?: number; results?: RawMedia[] }>('/public/v1/media', {
      config,
      query: { page, search },
      signal: context.signal,
    });
    const list = Array.isArray(raw?.results) ? raw.results : [];
    return {
      pages: typeof raw?.pages === 'number' ? raw.pages : 0,
      total: list.length,
      media: list.map((m) => ({
        id: m.id,
        name: m.name,
        originalName: m.originalName ?? null,
        path: m.path,
        createdAt: m.createdAt ?? null,
      })),
    };
  },
};
