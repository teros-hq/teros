import { boolArg, confluence, idArg, intArg, strArg } from '../lib/index.js';
import { READ, bodyFormatRead, cursor, defineTool, idParam, limit } from './_define.js';

const SORT_NOTE = 'Prefix with "-" for descending.';

export const listSpaces = defineTool({
  annotations: READ,
  description:
    'List spaces (Confluence REST v2 GET /wiki/api/v2/spaces). Filter by `keys` (space keys), `ids`, `type` (global, personal, collaboration, knowledge_base…), `status` (current, archived), `labels`. ' +
    'Cursor-paginated: pass `nextCursor` back as `cursor`. Returns {results:[{id,key,name,type,status,homepageId,…}],_links}. The numeric `id` is what page/blogpost tools need as spaceId.',
  properties: {
    keys: { type: 'array', items: { type: 'string' }, description: 'Space keys to include, e.g. ["ENG","HR"]' },
    ids: { type: 'array', items: { type: 'string' }, description: 'Numeric space ids to include' },
    type: { type: 'string', enum: ['global', 'collaboration', 'knowledge_base', 'personal', 'system', 'onboarding', 'xflow_sample_space'], description: 'Space type' },
    status: { type: 'string', enum: ['current', 'archived', 'trashed'], description: 'Space status (default: all non-trashed)' },
    labels: { type: 'array', items: { type: 'string' }, description: 'Space labels to match' },
    sort: { type: 'string', enum: ['id', '-id', 'key', '-key', 'name', '-name'], description: `Sort order. ${SORT_NOTE}` },
    descriptionFormat: { type: 'string', enum: ['plain', 'view'], description: 'Include the space description in this format' },
    limit,
    cursor,
  },
  handler: async (args, context, site) =>
    confluence(context, '/spaces', {
      site,
      params: {
        keys: Array.isArray(args.keys) ? (args.keys as unknown[]).map(String) : undefined,
        ids: Array.isArray(args.ids) ? (args.ids as unknown[]).map((v) => idArg({ v }, 'v')) : undefined,
        type: strArg(args, 'type'),
        status: strArg(args, 'status'),
        labels: Array.isArray(args.labels) ? (args.labels as unknown[]).map(String) : undefined,
        sort: strArg(args, 'sort'),
        'description-format': strArg(args, 'descriptionFormat'),
        limit: intArg(args, 'limit'),
        cursor: strArg(args, 'cursor'),
      },
    }),
});

export const getSpace = defineTool({
  annotations: READ,
  description:
    'Get one space by numeric id (GET /wiki/api/v2/spaces/{id}): key, name, type, status, homepageId, description. To start from a space KEY use get-space-by-key.',
  properties: {
    id: idParam('Space id'),
    descriptionFormat: { type: 'string', enum: ['plain', 'view'], description: 'Include the description in this format' },
    includeLabels: { type: 'boolean', description: 'Include space labels' },
    includePermissions: { type: 'boolean', description: 'Include permission assignments (needs admin-level access)' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/spaces/${idArg(args, 'id')}`, {
      site,
      params: {
        'description-format': strArg(args, 'descriptionFormat'),
        'include-labels': boolArg(args, 'includeLabels'),
        'include-permissions': boolArg(args, 'includePermissions'),
      },
    }),
});

export const getSpaceByKey = defineTool({
  annotations: READ,
  description:
    'Get one space by its KEY, e.g. "ENG" (GET /wiki/api/v2/spaces?keys=ENG — Confluence v2 has no get-by-key endpoint; this is the documented filter). Fails with an explicit "not found" when the key matches no space you can see, never returns a different space. Use the returned `id` as spaceId for create-page / list-space-pages.',
  properties: {
    key: { type: 'string', description: 'Space key, e.g. "ENG" (case-sensitive; personal spaces look like "~5b10ac8d82e05b22cc7d4ef5")' },
    descriptionFormat: { type: 'string', enum: ['plain', 'view'], description: 'Include the description in this format' },
  },
  required: ['key'],
  handler: async (args, context, site) => {
    const key = strArg(args, 'key', true);
    const res = (await confluence(context, '/spaces', {
      site,
      params: { keys: [key], 'description-format': strArg(args, 'descriptionFormat'), limit: 2 },
    })) as { results?: Array<Record<string, unknown>> };
    const hits = (res.results ?? []).filter((s) => s.key === key);
    if (hits.length === 0) {
      throw new Error(`Space with key ${JSON.stringify(key)} not found (or not visible to the connected account). Use list-spaces to see the spaces you can access.`);
    }
    return hits[0];
  },
});

export const listSpacePages = defineTool({
  annotations: READ,
  description:
    'Pages in a space (GET /wiki/api/v2/spaces/{id}/pages). `depth` "root" = only top-level pages, "all" (default) = every page. Filter by `title` (exact), `status` (current, archived, trashed, deleted). Bodies are NOT included unless `bodyFormat` is set (then responses get large). Cursor-paginated.',
  properties: {
    id: idParam('Space id'),
    depth: { type: 'string', enum: ['all', 'root'], description: '"root" = top-level pages only' },
    title: { type: 'string', description: 'Exact title filter' },
    status: { type: 'array', items: { type: 'string', enum: ['current', 'archived', 'deleted', 'trashed'] }, description: 'Statuses to include (default current)' },
    sort: { type: 'string', enum: ['id', '-id', 'created-date', '-created-date', 'modified-date', '-modified-date', 'title', '-title'], description: `Sort order. ${SORT_NOTE}` },
    bodyFormat: bodyFormatRead,
    limit,
    cursor,
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/spaces/${idArg(args, 'id')}/pages`, {
      site,
      params: {
        depth: strArg(args, 'depth'),
        title: strArg(args, 'title'),
        status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
        sort: strArg(args, 'sort'),
        'body-format': strArg(args, 'bodyFormat'),
        limit: intArg(args, 'limit'),
        cursor: strArg(args, 'cursor'),
      },
    }),
});

export const listSpaceBlogposts = defineTool({
  annotations: READ,
  description:
    'Blogposts in a space (GET /wiki/api/v2/spaces/{id}/blogposts). Filter by `title`, `status` (current, deleted, trashed). Bodies only with `bodyFormat`. Cursor-paginated.',
  properties: {
    id: idParam('Space id'),
    title: { type: 'string', description: 'Exact title filter' },
    status: { type: 'array', items: { type: 'string', enum: ['current', 'deleted', 'trashed'] }, description: 'Statuses to include (default current)' },
    sort: { type: 'string', enum: ['id', '-id', 'created-date', '-created-date', 'modified-date', '-modified-date'], description: `Sort order. ${SORT_NOTE}` },
    bodyFormat: bodyFormatRead,
    limit,
    cursor,
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/spaces/${idArg(args, 'id')}/blogposts`, {
      site,
      params: {
        title: strArg(args, 'title'),
        status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
        sort: strArg(args, 'sort'),
        'body-format': strArg(args, 'bodyFormat'),
        limit: intArg(args, 'limit'),
        cursor: strArg(args, 'cursor'),
      },
    }),
});

