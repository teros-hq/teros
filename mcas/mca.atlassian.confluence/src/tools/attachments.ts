import { confluence, idArg, intArg, strArg, boolArg } from '../lib/index.js';
import { DELETE, READ, WRITE, cursor, defineTool, idParam, limit } from './_define.js';

const listFilters = {
  status: { type: 'array', items: { type: 'string', enum: ['current', 'archived', 'trashed'] }, description: 'Statuses to include' },
  mediaType: { type: 'string', description: 'Filter by media type, e.g. "application/pdf"' },
  filename: { type: 'string', description: 'Filter by exact file name' },
  sort: { type: 'string', enum: ['created-date', '-created-date', 'modified-date', '-modified-date'], description: 'Sort order' },
  limit,
  cursor,
};
const listParams = (args: Record<string, unknown>) => ({
  status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
  mediaType: strArg(args, 'mediaType'),
  filename: strArg(args, 'filename'),
  sort: strArg(args, 'sort'),
  limit: intArg(args, 'limit'),
  cursor: strArg(args, 'cursor'),
});

export const listAttachments = defineTool({
  annotations: READ,
  description:
    'List attachments site-wide (GET /wiki/api/v2/attachments) the account can see; filter by `filename`, `mediaType`, `status`. For one page/blogpost use list-page-attachments / list-blogpost-attachments. Returns metadata only ({id:"att…",title,mediaType,fileSize,downloadLink,pageId,…}) — file bytes are NOT downloaded by this app. Cursor-paginated.',
  properties: listFilters,
  handler: async (args, context, site) => confluence(context, '/attachments', { site, params: listParams(args) }),
});

export const listPageAttachments = defineTool({
  annotations: READ,
  description: 'Attachments of a page (GET /wiki/api/v2/pages/{id}/attachments): metadata incl. attachment id ("att123"), title (file name), mediaType, fileSize, version, downloadLink. Cursor-paginated.',
  properties: { id: idParam('Page id'), ...listFilters },
  required: ['id'],
  handler: async (args, context, site) => confluence(context, `/pages/${idArg(args, 'id')}/attachments`, { site, params: listParams(args) }),
});

export const listBlogpostAttachments = defineTool({
  annotations: READ,
  description: 'Attachments of a blogpost (GET /wiki/api/v2/blogposts/{id}/attachments): metadata incl. attachment id, title, mediaType, fileSize, downloadLink. Cursor-paginated.',
  properties: { id: idParam('Blogpost id'), ...listFilters },
  required: ['id'],
  handler: async (args, context, site) => confluence(context, `/blogposts/${idArg(args, 'id')}/attachments`, { site, params: listParams(args) }),
});

export const getAttachment = defineTool({
  annotations: READ,
  description: 'Attachment metadata (GET /wiki/api/v2/attachments/{id}): title, mediaType, fileSize, comment, version, pageId/blogPostId, downloadLink (relative to the site\'s /wiki). Metadata only — bytes are not fetched. `id` is the string id from the list tools, e.g. "att123456".',
  properties: {
    id: { type: 'string', description: 'Attachment id, e.g. "att123456"' },
    version: { type: 'number', description: 'Historical version' },
    includeLabels: { type: 'boolean', description: 'Include labels' },
    includeVersions: { type: 'boolean', description: 'Include version history' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/attachments/${encodeURIComponent(strArg(args, 'id', true))}`, {
      site,
      params: { version: intArg(args, 'version'), 'include-labels': boolArg(args, 'includeLabels'), 'include-versions': boolArg(args, 'includeVersions') },
    }),
});

export const uploadAttachment = defineTool({
  annotations: WRITE,
  description:
    'Attach a file to a page or blogpost (**v1** — Confluence REST v2 has no upload endpoint): multipart/form-data to /wiki/rest/api/content/{id}/child/attachment with the required X-Atlassian-Token: nocheck header (built for you). ' +
    'Provide the bytes as `contentBase64` (standard base64) plus `filename`. `mode` "create" (default, POST) only ADDS and fails if a file with that name exists; "create-or-update" (PUT) adds OR uploads a NEW VERSION of the same-named file (the previous version stays in history). ' +
    '`minorEdit: true` suppresses the notification. Returns {results:[attachment]} — note the v1 shape (id like "att123", title, extensions.fileSize); use get-attachment for the v2 view. Needs permission to add attachments in the space; respect the site\'s upload size limit.',
  properties: {
    id: idParam('Page or blogpost id to attach to'),
    filename: { type: 'string', description: 'File name incl. extension, e.g. "report.pdf"' },
    contentBase64: { type: 'string', description: 'File bytes, base64-encoded' },
    mimeType: { type: 'string', description: 'MIME type, e.g. "application/pdf" (default application/octet-stream)' },
    comment: { type: 'string', description: 'Attachment comment / version note' },
    minorEdit: { type: 'boolean', description: 'true = no notification email / activity stream entry' },
    mode: { type: 'string', enum: ['create', 'create-or-update'], description: '"create" (default) fails on a duplicate name; "create-or-update" uploads a new version' },
  },
  required: ['id', 'filename', 'contentBase64'],
  handler: async (args, context, site) => {
    const id = idArg(args, 'id');
    const filename = strArg(args, 'filename', true);
    const b64 = strArg(args, 'contentBase64', true).replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new Error('contentBase64 is not valid standard base64.');
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0) throw new Error('contentBase64 decodes to an empty file.');
    const mode = strArg(args, 'mode') ?? 'create';
    if (mode !== 'create' && mode !== 'create-or-update') throw new Error('mode must be "create" or "create-or-update".');

    const form = new FormData();
    form.append('file', new Blob([bytes], { type: strArg(args, 'mimeType') ?? 'application/octet-stream' }), filename);
    const comment = strArg(args, 'comment');
    if (comment !== undefined) form.append('comment', comment);
    const minor = boolArg(args, 'minorEdit');
    if (minor !== undefined) form.append('minorEdit', String(minor));
    return confluence(context, `/content/${id}/child/attachment`, {
      api: 'v1',
      method: mode === 'create' ? 'POST' : 'PUT',
      site,
      form,
    });
  },
});

export const deleteAttachment = defineTool({
  annotations: DELETE,
  description:
    'Delete an attachment (DELETE /wiki/api/v2/attachments/{id}). DEFAULT: moves it to the TRASH (recoverable). `purge: true` PERMANENTLY deletes — IRREVERSIBLE — and only works on an already-trashed attachment. Needs delete-attachment permission in the space. Returns {success:true,status:204}.',
  properties: {
    id: { type: 'string', description: 'Attachment id, e.g. "att123456" (digits-only ids are accepted too)' },
    purge: { type: 'boolean', description: 'PERMANENT delete of an already-trashed attachment (IRREVERSIBLE)' },
  },
  required: ['id'],
  handler: async (args, context, site) => {
    const raw = strArg(args, 'id', true);
    const id = raw.replace(/^att/i, '');
    if (!/^\d+$/.test(id)) throw new Error(`id ${JSON.stringify(raw)} is not an attachment id (expected "att123456" or 123456).`);
    return confluence(context, `/attachments/${id}`, { method: 'DELETE', site, params: { purge: boolArg(args, 'purge') } });
  },
});
