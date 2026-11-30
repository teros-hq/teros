import { boolArg, confluence, idArg, intArg, optIdArg, strArg } from '../lib/index.js';
import { buildBody, BODY_FORMAT_PARAM, BODY_PARAM } from '../lib/index.js';
import { DELETE, OVERWRITE, READ, WRITE, cursor, defineTool, idParam, limit } from './_define.js';
import { EXPECTED_VERSION_PARAM, VERSION_MESSAGE_PARAM, assertExpectedVersion, fetchCurrent, withVersionInfo } from './_content.js';

const ALL_V2 = 'Comments are fully covered by Confluence REST v2 (footer AND inline) — no v1 endpoint is used.';
const bodyFmt = { type: 'string', enum: ['storage', 'atlas_doc_format'], description: 'Include comment bodies in this representation (omitted = no body returned)' };
const listProps = (extra: Record<string, unknown> = {}) => ({
  id: idParam('Page or blogpost id'),
  bodyFormat: bodyFmt,
  status: { type: 'array', items: { type: 'string', enum: ['current', 'archived', 'trashed', 'deleted', 'historical', 'draft'] }, description: 'Statuses to include' },
  sort: { type: 'string', enum: ['created-date', '-created-date', 'modified-date', '-modified-date'], description: 'Sort order' },
  limit,
  cursor,
  ...extra,
});
const resolution = {
  type: 'array',
  items: { type: 'string', enum: ['resolved', 'open', 'dangling', 'reopened'] },
  description: 'Only inline comments in these resolution states',
};
const listParams = (args: Record<string, unknown>) => ({
  'body-format': strArg(args, 'bodyFormat'),
  status: Array.isArray(args.status) ? (args.status as unknown[]).map(String) : undefined,
  sort: strArg(args, 'sort'),
  limit: intArg(args, 'limit'),
  cursor: strArg(args, 'cursor'),
});

export const listPageFooterComments = defineTool({
  annotations: READ,
  description: `Footer comments of a page (GET /wiki/api/v2/pages/{id}/footer-comments). Bodies only with bodyFormat. Replies are separate: use list-footer-comment-replies. ${ALL_V2} Cursor-paginated.`,
  properties: listProps(),
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/footer-comments`, { site, params: listParams(args) }),
});

export const listPageInlineComments = defineTool({
  annotations: READ,
  description: `Inline comments of a page (GET /wiki/api/v2/pages/{id}/inline-comments): comments anchored to selected text; each has resolutionStatus and properties.inline-original-selection. Filter with resolutionStatus. ${ALL_V2} Cursor-paginated.`,
  properties: listProps({ resolutionStatus: resolution }),
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/inline-comments`, {
      site,
      params: {
        ...listParams(args),
        'resolution-status': Array.isArray(args.resolutionStatus) ? (args.resolutionStatus as unknown[]).map(String) : undefined,
      },
    }),
});

export const listBlogpostFooterComments = defineTool({
  annotations: READ,
  description: `Footer comments of a blogpost (GET /wiki/api/v2/blogposts/{id}/footer-comments). ${ALL_V2} Cursor-paginated.`,
  properties: listProps(),
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/blogposts/${idArg(args, 'id')}/footer-comments`, { site, params: listParams(args) }),
});

export const listBlogpostInlineComments = defineTool({
  annotations: READ,
  description: `Inline comments of a blogpost (GET /wiki/api/v2/blogposts/{id}/inline-comments), filterable by resolutionStatus. ${ALL_V2} Cursor-paginated.`,
  properties: listProps({ resolutionStatus: resolution }),
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/blogposts/${idArg(args, 'id')}/inline-comments`, {
      site,
      params: {
        ...listParams(args),
        'resolution-status': Array.isArray(args.resolutionStatus) ? (args.resolutionStatus as unknown[]).map(String) : undefined,
      },
    }),
});

export const getFooterComment = defineTool({
  annotations: READ,
  description: 'Get a footer comment (GET /wiki/api/v2/footer-comments/{comment-id}); carries version.number, pageId/blogPostId, parentCommentId. Body only with bodyFormat.',
  properties: { id: idParam('Footer comment id'), bodyFormat: bodyFmt, version: { type: 'number', description: 'Historical version' } },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/footer-comments/${idArg(args, 'id')}`, {
      site,
      params: { 'body-format': strArg(args, 'bodyFormat'), version: intArg(args, 'version') },
    }),
});

export const getInlineComment = defineTool({
  annotations: READ,
  description: 'Get an inline comment (GET /wiki/api/v2/inline-comments/{comment-id}); carries version.number, resolutionStatus and the original text selection. Body only with bodyFormat.',
  properties: { id: idParam('Inline comment id'), bodyFormat: bodyFmt, version: { type: 'number', description: 'Historical version' } },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/inline-comments/${idArg(args, 'id')}`, {
      site,
      params: { 'body-format': strArg(args, 'bodyFormat'), version: intArg(args, 'version') },
    }),
});

export const listFooterCommentReplies = defineTool({
  annotations: READ,
  description: `Replies (child comments) of a footer comment (GET /wiki/api/v2/footer-comments/{id}/children). ${ALL_V2}`,
  properties: { id: idParam('Footer comment id'), bodyFormat: bodyFmt, sort: { type: 'string', enum: ['created-date', '-created-date', 'modified-date', '-modified-date'], description: 'Sort order' }, limit, cursor },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/footer-comments/${idArg(args, 'id')}/children`, {
      site,
      params: { 'body-format': strArg(args, 'bodyFormat'), sort: strArg(args, 'sort'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

export const listInlineCommentReplies = defineTool({
  annotations: READ,
  description: `Replies (child comments) of an inline comment (GET /wiki/api/v2/inline-comments/{id}/children). ${ALL_V2}`,
  properties: { id: idParam('Inline comment id'), bodyFormat: bodyFmt, sort: { type: 'string', enum: ['created-date', '-created-date', 'modified-date', '-modified-date'], description: 'Sort order' }, limit, cursor },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/inline-comments/${idArg(args, 'id')}/children`, {
      site,
      params: { 'body-format': strArg(args, 'bodyFormat'), sort: strArg(args, 'sort'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

export const createFooterComment = defineTool({
  annotations: WRITE,
  description:
    `Add a footer comment (POST /wiki/api/v2/footer-comments). Target EXACTLY ONE of pageId, blogPostId, attachmentId or parentCommentId (a reply to another footer comment). Body formats as elsewhere (storage XHTML default, ADF, plain; no Markdown). Notifies watchers/mentioned users. ${ALL_V2}`,
  properties: {
    pageId: idParam('Comment on this page'),
    blogPostId: idParam('Comment on this blogpost'),
    attachmentId: { type: 'string', description: 'Comment on this attachment (attachment id as returned by list-*-attachments, e.g. "att123")' },
    parentCommentId: idParam('Reply to this footer comment'),
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
  },
  required: ['body'],
  handler: async (args, context, site) => {
    const pageId = optIdArg(args, 'pageId');
    const blogPostId = optIdArg(args, 'blogPostId');
    const parentCommentId = optIdArg(args, 'parentCommentId');
    const attachmentId = strArg(args, 'attachmentId');
    const targets = [pageId, blogPostId, parentCommentId, attachmentId].filter((x) => x !== undefined);
    if (targets.length !== 1) throw new Error('Pass exactly one of pageId, blogPostId, attachmentId, parentCommentId.');
    return confluence(context, '/footer-comments', {
      method: 'POST',
      site,
      body: { pageId, blogPostId, parentCommentId, attachmentId, body: buildBody(args.body, args.bodyFormat) },
    });
  },
});

export const createInlineComment = defineTool({
  annotations: WRITE,
  description:
    `Add an inline comment (POST /wiki/api/v2/inline-comments). Anchor it to text: target pageId or blogPostId AND give \`textSelection\` — the exact text to highlight (must exist in the content). If that text occurs several times pass textSelectionMatchCount (how many times it occurs) and textSelectionMatchIndex (0-based which one) — Confluence rejects an ambiguous selection. To REPLY to an existing inline comment pass parentCommentId instead (no selection). ${ALL_V2}`,
  properties: {
    pageId: idParam('Comment on this page'),
    blogPostId: idParam('Comment on this blogpost'),
    parentCommentId: idParam('Reply to this inline comment (then no textSelection)'),
    textSelection: { type: 'string', description: 'Exact text to anchor the comment to' },
    textSelectionMatchCount: { type: 'number', description: 'How many times textSelection occurs in the content' },
    textSelectionMatchIndex: { type: 'number', description: '0-based index of the occurrence to anchor to' },
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
  },
  required: ['body'],
  handler: async (args, context, site) => {
    const pageId = optIdArg(args, 'pageId');
    const blogPostId = optIdArg(args, 'blogPostId');
    const parentCommentId = optIdArg(args, 'parentCommentId');
    const textSelection = strArg(args, 'textSelection');
    if ([pageId, blogPostId, parentCommentId].filter((x) => x !== undefined).length !== 1) {
      throw new Error('Pass exactly one of pageId, blogPostId, parentCommentId.');
    }
    if (!parentCommentId && !textSelection) throw new Error('textSelection is required for a new inline comment (the text to anchor to).');
    if (parentCommentId && textSelection) throw new Error('A reply (parentCommentId) has no text selection; drop textSelection.');
    return confluence(context, '/inline-comments', {
      method: 'POST',
      site,
      body: {
        pageId,
        blogPostId,
        parentCommentId,
        body: buildBody(args.body, args.bodyFormat),
        inlineCommentProperties: textSelection
          ? {
              textSelection,
              textSelectionMatchCount: intArg(args, 'textSelectionMatchCount') ?? 1,
              textSelectionMatchIndex: intArg(args, 'textSelectionMatchIndex') ?? 0,
            }
          : undefined,
      },
    });
  },
});

export const updateFooterComment = defineTool({
  annotations: OVERWRITE,
  description:
    'Edit a footer comment (PUT /wiki/api/v2/footer-comments/{comment-id}). OVERWRITES the comment body entirely. Needs version = current+1 like pages: the tool reads the live version and bumps it (returns `versionBump`); `expectedVersion` = optimistic lock. Only the comment author (or an admin) may edit. ' + ALL_V2,
  properties: { id: idParam('Footer comment id'), body: BODY_PARAM, bodyFormat: BODY_FORMAT_PARAM, expectedVersion: EXPECTED_VERSION_PARAM, versionMessage: VERSION_MESSAGE_PARAM },
  required: ['id', 'body'],
  handler: async (args, context, site) => {
    const id = idArg(args, 'id');
    const body = buildBody(args.body, args.bodyFormat);
    const current = await fetchCurrent(context, `/footer-comments/${id}`, site, `footer comment ${id}`);
    assertExpectedVersion(current, intArg(args, 'expectedVersion'), `footer comment ${id}`);
    const res = await confluence(context, `/footer-comments/${id}`, {
      method: 'PUT',
      site,
      body: { version: { number: current.versionNumber + 1, message: strArg(args, 'versionMessage') }, body },
    });
    return withVersionInfo(res, current.versionNumber);
  },
});

export const updateInlineComment = defineTool({
  annotations: OVERWRITE,
  description:
    'Edit an inline comment and/or resolve/reopen it (PUT /wiki/api/v2/inline-comments/{comment-id}). Pass `body` (OVERWRITES the comment text) and/or `resolved` (true = resolve, false = reopen). Needs version = current+1: handled for you (`versionBump` in the result); `expectedVersion` = optimistic lock. If only `resolved` is given, the current body is re-sent unchanged (storage format) because the API requires a body. ' + ALL_V2,
  properties: {
    id: idParam('Inline comment id'),
    body: BODY_PARAM,
    bodyFormat: BODY_FORMAT_PARAM,
    resolved: { type: 'boolean', description: 'true = resolve the thread, false = reopen it' },
    expectedVersion: EXPECTED_VERSION_PARAM,
    versionMessage: VERSION_MESSAGE_PARAM,
  },
  required: ['id'],
  handler: async (args, context, site) => {
    const id = idArg(args, 'id');
    const hasBody = args.body !== undefined && args.body !== null && args.body !== '';
    const resolved = boolArg(args, 'resolved');
    if (!hasBody && resolved === undefined) throw new Error('Nothing to update: pass `body` and/or `resolved`.');
    let body = hasBody ? buildBody(args.body, args.bodyFormat) : undefined;
    const current = await fetchCurrent(context, `/inline-comments/${id}`, site, `inline comment ${id}`);
    assertExpectedVersion(current, intArg(args, 'expectedVersion'), `inline comment ${id}`);
    if (!body) {
      const full = (await confluence(context, `/inline-comments/${id}`, { site, params: { 'body-format': 'storage' } })) as {
        body?: { storage?: { value?: unknown } };
      };
      const value = full.body?.storage?.value;
      if (typeof value !== 'string') throw new Error(`Could not read the current body of inline comment ${id} to re-send it; refusing to overwrite it with nothing.`);
      body = { representation: 'storage', value };
    }
    const res = await confluence(context, `/inline-comments/${id}`, {
      method: 'PUT',
      site,
      body: { version: { number: current.versionNumber + 1, message: strArg(args, 'versionMessage') }, body, resolved },
    });
    return withVersionInfo(res, current.versionNumber);
  },
});

export const deleteFooterComment = defineTool({
  annotations: DELETE,
  description: 'Delete a footer comment (DELETE /wiki/api/v2/footer-comments/{comment-id}). IRREVERSIBLE: comments have no trash; replies under it go with it. Returns {success:true,status:204}.',
  properties: { id: idParam('Footer comment id') },
  required: ['id'],
  handler: async (args, context, site) => confluence(context, `/footer-comments/${idArg(args, 'id')}`, { method: 'DELETE', site }),
});

export const deleteInlineComment = defineTool({
  annotations: DELETE,
  description: 'Delete an inline comment (DELETE /wiki/api/v2/inline-comments/{comment-id}). IRREVERSIBLE: no trash; the highlighted text stays, the comment and its replies go. Prefer update-inline-comment resolved=true to close a thread. Returns {success:true,status:204}.',
  properties: { id: idParam('Inline comment id') },
  required: ['id'],
  handler: async (args, context, site) => confluence(context, `/inline-comments/${idArg(args, 'id')}`, { method: 'DELETE', site }),
});
