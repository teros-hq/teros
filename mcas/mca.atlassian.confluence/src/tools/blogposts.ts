import { boolArg, confluence, idArg, intArg, strArg } from '../lib/index.js';
import { buildBody, BODY_FORMAT_PARAM, BODY_PARAM } from '../lib/index.js';
import { DELETE, OVERWRITE, READ, WRITE, bodyFormatRead, cursor, defineTool, idParam, limit } from './_define.js';
import { EXPECTED_VERSION_PARAM, VERSION_MESSAGE_PARAM, assertExpectedVersion, fetchCurrent, withVersionInfo } from './_content.js';
import { resolveSpaceId } from './pages.js';

export const listBlogposts = defineTool({
  annotations: READ,
  description:
    'List blogposts (GET /wiki/api/v2/blogposts). Filter by `spaceIds`, exact `title`, `status` (current, deleted, trashed), `ids`. Bodies only with `bodyFormat`. Cursor-paginated. For one space see list-space-blogposts; for full-text/date queries use search-content (CQL: `type = blogpost AND …`).',
  properties: {
    ids: { type: 'array', items: { type: 'string' }, description: 'Blogpost ids to fetch' },
    spaceIds: { type: 'array', items: { type: 'string' }, description: 'Only blogposts in these spaces (numeric ids)' },
    title: { type: 'string', description: 'Exact title filter' },
    status: { type: 'array', items: { type: 'string', enum: ['current', 'deleted', 'trashed'] }, description: 'Statuses to include (default current)' },
    sort: { type: 'string', enum: ['id', '-id', 'created-date', '-created-date', 'modified-date', '-modified-date'], description: 'Sort order ("-" = descending)' },
    bodyFormat: bodyFormatRead,
    limit,
    cursor,
  },
  handler: async (args, context, site) =>
    confluence(context, '/blogposts', {
      site,
      params: {
        id: Array.isArray(args.ids) ? (args.ids as unknown[]).map((v) => idArg({ v }, 'v')) : undefined,
        'space-id': Array.isArray(args.spaceIds) ? (args.spaceIds as unknown[]).map((v) => idArg({ v }, 'v')) : undefined,
        title: strArg(args, 'title'),
        status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
        sort: strArg(args, 'sort'),
        'body-format': strArg(args, 'bodyFormat'),
        limit: intArg(args, 'limit'),
        cursor: strArg(args, 'cursor'),
      },
    }),
});

export const getBlogpost = defineTool({
  annotations: READ,
  description:
    'Get a blogpost (GET /wiki/api/v2/blogposts/{id}). Always carries `version.number`. The BODY is only returned when `bodyFormat` is set ("storage" XHTML or "atlas_doc_format" ADF; value is a string in body.<format>.value).',
  properties: {
    id: idParam('Blogpost id'),
    bodyFormat: bodyFormatRead,
    version: { type: 'number', description: 'Fetch a historical version' },
    getDraft: { type: 'boolean', description: 'Return the draft version' },
    includeLabels: { type: 'boolean', description: 'Include labels' },
    includeOperations: { type: 'boolean', description: 'Include what the current user may do' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/blogposts/${idArg(args, 'id')}`, {
      site,
      params: {
        'body-format': strArg(args, 'bodyFormat'),
        version: intArg(args, 'version'),
        'get-draft': boolArg(args, 'getDraft'),
        'include-labels': boolArg(args, 'includeLabels'),
        'include-operations': boolArg(args, 'includeOperations'),
      },
    }),
});

export const createBlogpost = defineTool({
  annotations: WRITE,
  description:
    'Create a blogpost (POST /wiki/api/v2/blogposts) in a space: `spaceId` OR `spaceKey`, plus `title` and `body`. Body formats as in create-page (storage XHTML default, ADF, plain; Markdown is NOT converted and a tagless string is rejected). status "current" (default) publishes it and may notify followers; "draft" keeps it unpublished. `private: true` restricts it to the creator.',
  properties: {
    spaceId: idParam('Space id (alternative: spaceKey)'),
    spaceKey: { type: 'string', description: 'Space key (alternative to spaceId)' },
    title: { type: 'string', description: 'Blogpost title' },
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
    status: { type: 'string', enum: ['current', 'draft'], description: '"current" publishes (default); "draft" saves unpublished' },
    private: { type: 'boolean', description: 'Restrict the blogpost to the creator' },
  },
  required: ['title', 'body'],
  handler: async (args, context, site) => {
    const spaceId = await resolveSpaceId(args, context, site);
    const body = buildBody(args.body, args.bodyFormat);
    return confluence(context, '/blogposts', {
      method: 'POST',
      site,
      params: { private: boolArg(args, 'private') },
      body: { spaceId, status: strArg(args, 'status') ?? 'current', title: strArg(args, 'title', true), body },
    });
  },
});

export const updateBlogpost = defineTool({
  annotations: OVERWRITE,
  description:
    'Update a blogpost (PUT /wiki/api/v2/blogposts/{id}). OVERWRITES: `body` REPLACES the whole existing body — read it first (get-blogpost with bodyFormat), edit, send the full result. `body` is required (the API has no title-only update for blogposts); `title` defaults to the current one. ' +
    'VERSIONING handled for you: the tool reads the live version and sends current+1 (Confluence rejects anything else), returning `versionBump:{from,to}`. `expectedVersion` = optimistic lock: if the live version differs, nothing is written. Trashed/archived blogposts are refused.',
  properties: {
    id: idParam('Blogpost id'),
    title: { type: 'string', description: 'New title (default: keep the current title)' },
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
    expectedVersion: EXPECTED_VERSION_PARAM,
    versionMessage: VERSION_MESSAGE_PARAM,
  },
  required: ['id', 'body'],
  handler: async (args, context, site) => {
    const id = idArg(args, 'id');
    const writeBody = buildBody(args.body, args.bodyFormat);
    const expected = intArg(args, 'expectedVersion');
    const current = await fetchCurrent(context, `/blogposts/${id}`, site, `blogpost ${id}`);
    assertExpectedVersion(current, expected, `blogpost ${id}`);
    if (current.status !== 'current' && current.status !== 'draft') {
      throw new Error(`Blogpost ${id} has status ${JSON.stringify(current.status)}; only "current" or "draft" blogposts can be updated.`);
    }
    const res = await confluence(context, `/blogposts/${id}`, {
      method: 'PUT',
      site,
      body: {
        id,
        status: current.status,
        title: strArg(args, 'title') ?? current.title,
        body: writeBody,
        version: { number: current.versionNumber + 1, message: strArg(args, 'versionMessage') },
      },
    });
    return withVersionInfo(res, current.versionNumber);
  },
});

export const deleteBlogpost = defineTool({
  annotations: DELETE,
  description:
    'Delete a blogpost (DELETE /wiki/api/v2/blogposts/{id}). DEFAULT: moves it to the TRASH (recoverable). `purge: true` PERMANENTLY deletes — IRREVERSIBLE — and only works on an already-trashed blogpost. `draft: true` discards an unpublished draft (permanent). Returns {success:true,status:204}.',
  properties: {
    id: idParam('Blogpost id'),
    purge: { type: 'boolean', description: 'PERMANENT delete of an already-trashed blogpost (IRREVERSIBLE)' },
    draft: { type: 'boolean', description: 'Discard a draft (permanent)' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/blogposts/${idArg(args, 'id')}`, {
      method: 'DELETE',
      site,
      params: { purge: boolArg(args, 'purge'), draft: boolArg(args, 'draft') },
    }),
});
