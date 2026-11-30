import { boolArg, confluence, idArg, intArg, optIdArg, strArg } from '../lib/index.js';
import { buildBody, BODY_FORMAT_PARAM, BODY_PARAM } from '../lib/index.js';
import {
  DELETE,
  OVERWRITE,
  READ,
  WRITE,
  bodyFormatRead,
  cursor,
  defineTool,
  idParam,
  limit,
} from './_define.js';
import { EXPECTED_VERSION_PARAM, VERSION_MESSAGE_PARAM, assertExpectedVersion, fetchCurrent, withVersionInfo } from './_content.js';

const STATUS_LIST = (values: string[]) => ({ type: 'array', items: { type: 'string', enum: values }, description: `Statuses to include (default current)` });

export const listPages = defineTool({
  annotations: READ,
  description:
    'List pages across spaces (GET /wiki/api/v2/pages). Filter by `spaceIds`, exact `title`, `status`, `ids`, `subtype` (page|live). Bodies only with `bodyFormat` (large). Cursor-paginated. To list ONE space use list-space-pages; for free-text / label / date queries use search-content (CQL) — this endpoint cannot do full-text search.',
  properties: {
    ids: { type: 'array', items: { type: 'string' }, description: 'Page ids to fetch' },
    spaceIds: { type: 'array', items: { type: 'string' }, description: 'Only pages in these spaces (numeric ids)' },
    title: { type: 'string', description: 'Exact title filter' },
    status: STATUS_LIST(['current', 'archived', 'deleted', 'trashed']),
    subtype: { type: 'string', enum: ['live', 'page'], description: 'Page subtype' },
    sort: { type: 'string', enum: ['id', '-id', 'created-date', '-created-date', 'modified-date', '-modified-date', 'title', '-title'], description: 'Sort order ("-" = descending)' },
    bodyFormat: bodyFormatRead,
    limit,
    cursor,
  },
  handler: async (args, context, site) =>
    confluence(context, '/pages', {
      site,
      params: {
        id: Array.isArray(args.ids) ? (args.ids as unknown[]).map((v) => idArg({ v }, 'v')) : undefined,
        'space-id': Array.isArray(args.spaceIds) ? (args.spaceIds as unknown[]).map((v) => idArg({ v }, 'v')) : undefined,
        title: strArg(args, 'title'),
        status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
        subtype: strArg(args, 'subtype'),
        sort: strArg(args, 'sort'),
        'body-format': strArg(args, 'bodyFormat'),
        limit: intArg(args, 'limit'),
        cursor: strArg(args, 'cursor'),
      },
    }),
});

export const getPage = defineTool({
  annotations: READ,
  description:
    'Get a page (GET /wiki/api/v2/pages/{id}). The response ALWAYS carries `version.number` (needed to understand update conflicts; update-page reads it for you). ' +
    'The BODY IS ONLY RETURNED when `bodyFormat` is set: "storage" (XHTML, what you edit and send back) or "atlas_doc_format" (ADF JSON); the value arrives as a STRING in body.<format>.value. Optional include flags add labels, operations, collaborators. 404 also for content you cannot see.',
  properties: {
    id: idParam('Page id'),
    bodyFormat: bodyFormatRead,
    version: { type: 'number', description: 'Fetch a historical version instead of the current one' },
    getDraft: { type: 'boolean', description: 'Return the draft version (default: the published one)' },
    status: { type: 'array', items: { type: 'string', enum: ['current', 'archived', 'trashed', 'deleted', 'historical', 'draft'] }, description: 'Statuses to accept (needed to read trashed/archived pages)' },
    includeLabels: { type: 'boolean', description: 'Include labels' },
    includeOperations: { type: 'boolean', description: 'Include what the current user may do (update, delete, …)' },
    includeCollaborators: { type: 'boolean', description: 'Include collaborators' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}`, {
      site,
      params: {
        'body-format': strArg(args, 'bodyFormat'),
        version: intArg(args, 'version'),
        'get-draft': boolArg(args, 'getDraft'),
        status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
        'include-labels': boolArg(args, 'includeLabels'),
        'include-operations': boolArg(args, 'includeOperations'),
        'include-collaborators': boolArg(args, 'includeCollaborators'),
      },
    }),
});

export const createPage = defineTool({
  annotations: WRITE,
  description:
    'Create a page (POST /wiki/api/v2/pages). Provide the space as `spaceId` (numeric) OR `spaceKey` (resolved via GET /spaces?keys= — an unknown key fails, nothing is guessed). `title` and `body` are required. ' +
    'BODY: bodyFormat "storage" (default) = storage-format XHTML like "<h2>Intro</h2><p>Text</p>"; "atlas_doc_format" = ADF; "plain" = plain text. MARKDOWN IS NOT CONVERTED (a tagless string is rejected so it is never stored as literal Markdown). ' +
    'Without `parentId` the page is created at the top level of the space (under the homepage tree root); `parentId` nests it. status "current" (default) publishes it, "draft" keeps it unpublished. `private: true` restricts it to the creator. ' +
    'Creates visible content and may notify watchers. Returns the page incl. id and version 1. Titles must be unique within a space (409 otherwise).',
  properties: {
    spaceId: idParam('Space id (alternative: spaceKey)'),
    spaceKey: { type: 'string', description: 'Space key, e.g. "ENG" (alternative to spaceId)' },
    title: { type: 'string', description: 'Page title (unique within the space)' },
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
    parentId: idParam('Parent page id (omit for a top-level page)'),
    status: { type: 'string', enum: ['current', 'draft'], description: '"current" publishes (default); "draft" saves unpublished' },
    private: { type: 'boolean', description: 'Restrict the page to the creator' },
  },
  required: ['title', 'body'],
  handler: async (args, context, site) => {
    const spaceId = await resolveSpaceId(args, context, site);
    const body = buildBody(args.body, args.bodyFormat);
    return confluence(context, '/pages', {
      method: 'POST',
      site,
      params: { private: boolArg(args, 'private') },
      body: {
        spaceId,
        status: strArg(args, 'status') ?? 'current',
        title: strArg(args, 'title', true),
        parentId: optIdArg(args, 'parentId'),
        body,
      },
    });
  },
});

export const updatePage = defineTool({
  annotations: OVERWRITE,
  description:
    'Update a page. OVERWRITES: the provided body REPLACES the whole existing body (there is no patch/append) — read the page with get-page (bodyFormat) first, modify, send the full result. ' +
    'VERSIONING (the Confluence footgun, handled for you): Confluence rejects an update unless it carries version.number = current + 1. This tool GETs the live version, sends current+1 and returns `versionBump:{from,to}`. ' +
    'Pass `expectedVersion` (the version you read) for optimistic locking: if someone edited in between, NOTHING is written and a conflict error says so. A 409 from Confluence still surfaces verbatim (race between our read and write): re-read and retry. ' +
    'With `body`: PUT /wiki/api/v2/pages/{id} (title defaults to the current title). Without `body` but with `title`: only renames (PUT /pages/{id}/title). Moving a page is not supported here. ' +
    'Body formats as in create-page (storage XHTML default, ADF, plain; no Markdown). status stays what it is ("current"/"draft"); archived or trashed pages are refused. Updating a published page notifies watchers.',
  properties: {
    id: idParam('Page id'),
    title: { type: 'string', description: 'New title (omit to keep the current title when `body` is given)' },
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
    expectedVersion: EXPECTED_VERSION_PARAM,
    versionMessage: VERSION_MESSAGE_PARAM,
  },
  required: ['id'],
  handler: async (args, context, site) => {
    const id = idArg(args, 'id');
    const title = strArg(args, 'title');
    const hasBody = args.body !== undefined && args.body !== null && args.body !== '';
    if (!hasBody && !title) throw new Error('Nothing to update: pass `body` and/or `title`.');
    const writeBody = hasBody ? buildBody(args.body, args.bodyFormat) : undefined; // validate before any request
    const expected = intArg(args, 'expectedVersion');

    const current = await fetchCurrent(context, `/pages/${id}`, site, `page ${id}`);
    assertExpectedVersion(current, expected, `page ${id}`);
    if (current.status !== 'current' && current.status !== 'draft') {
      throw new Error(`Page ${id} has status ${JSON.stringify(current.status)}; only "current" or "draft" pages can be updated. Restore it in Confluence first.`);
    }

    if (!writeBody) {
      const res = await confluence(context, `/pages/${id}/title`, {
        method: 'PUT',
        site,
        body: { status: current.status, title },
      });
      return withVersionInfo(res, current.versionNumber);
    }
    const res = await confluence(context, `/pages/${id}`, {
      method: 'PUT',
      site,
      body: {
        id,
        status: current.status,
        title: title ?? current.title,
        body: writeBody,
        version: { number: current.versionNumber + 1, message: strArg(args, 'versionMessage') },
      },
    });
    return withVersionInfo(res, current.versionNumber);
  },
});

export const deletePage = defineTool({
  annotations: DELETE,
  description:
    'Delete a page (DELETE /wiki/api/v2/pages/{id}). DEFAULT: moves the page to the TRASH (recoverable by a space admin / from the trash). ' +
    '`purge: true` PERMANENTLY deletes — IRREVERSIBLE — and only works on a page that is ALREADY trashed (call once without purge, then again with purge). `draft: true` discards an unpublished draft (permanent, no trash). ' +
    'Child pages are not deleted but re-parented by Confluence. Returns {success:true,status:204}.',
  properties: {
    id: idParam('Page id'),
    purge: { type: 'boolean', description: 'PERMANENT delete of an already-trashed page (IRREVERSIBLE)' },
    draft: { type: 'boolean', description: 'Discard a draft (permanent)' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}`, {
      method: 'DELETE',
      site,
      params: { purge: boolArg(args, 'purge'), draft: boolArg(args, 'draft') },
    }),
});

export const listPageChildren = defineTool({
  annotations: READ,
  description:
    'Direct child PAGES of a page (GET /wiki/api/v2/pages/{id}/children): [{id,title,status,spaceId,childPosition}]. Only pages — folders/whiteboards under the page are not listed here. Cursor-paginated. For the whole subtree use list-page-descendants.',
  properties: {
    id: idParam('Page id'),
    sort: { type: 'string', description: 'Sort field, e.g. "child-position" (default) or "-title"' },
    limit,
    cursor,
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/children`, {
      site,
      params: { sort: strArg(args, 'sort'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

export const listPageDescendants = defineTool({
  annotations: READ,
  description:
    'All descendants of a page, any content type, flattened (GET /wiki/api/v2/pages/{id}/descendants). `depth` limits the levels (1 = children). Each entry has id, title, type, status, parentId, depth, childPosition. Cursor-paginated.',
  properties: { id: idParam('Page id'), depth: { type: 'number', description: 'Max depth (1 = direct children)' }, limit, cursor },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/descendants`, {
      site,
      params: { depth: intArg(args, 'depth'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

export const listPageAncestors = defineTool({
  annotations: READ,
  description:
    'Ancestors of a page, from the root down to the direct parent (GET /wiki/api/v2/pages/{id}/ancestors): [{id,type}] (ids only — fetch titles with get-page). Not paginated beyond `limit`.',
  properties: { id: idParam('Page id'), limit },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/ancestors`, { site, params: { limit: intArg(args, 'limit') } }),
});

export const listPageVersions = defineTool({
  annotations: READ,
  description:
    'Version history of a page (GET /wiki/api/v2/pages/{id}/versions): [{number,message,minorEdit,authorId,createdAt}]. Use it to see which version is current and who changed what before an update-page. `bodyFormat` includes each version\'s body (large). Cursor-paginated.',
  properties: {
    id: idParam('Page id'),
    bodyFormat: bodyFormatRead,
    sort: { type: 'string', enum: ['modified-date', '-modified-date'], description: 'Sort order' },
    limit,
    cursor,
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/versions`, {
      site,
      params: { 'body-format': strArg(args, 'bodyFormat'), sort: strArg(args, 'sort'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

/** spaceId, or spaceKey resolved through GET /spaces?keys= (exact match required; no guessing). */
export async function resolveSpaceId(
  args: Record<string, unknown>,
  context: Parameters<typeof confluence>[0],
  site: string | undefined,
): Promise<string> {
  const id = optIdArg(args, 'spaceId');
  const key = strArg(args, 'spaceKey');
  if (id && key) throw new Error('Pass spaceId OR spaceKey, not both.');
  if (id) return id;
  if (!key) throw new Error('spaceId or spaceKey is required.');
  const res = (await confluence(context, '/spaces', { site, params: { keys: [key], limit: 2 } })) as {
    results?: Array<{ id?: unknown; key?: unknown }>;
  };
  const hit = (res.results ?? []).find((s) => s.key === key);
  if (!hit || hit.id === undefined) {
    throw new Error(`Space with key ${JSON.stringify(key)} not found (or not visible to the connected account). Use list-spaces to see available spaces.`);
  }
  return String(hit.id);
}
