import { Buffer } from 'node:buffer';
import { boolArg, intArg, jira, objArg, pathArg, strArg, toAdf } from '../lib/index.js';
import { DELETE, READ, WRITE, WRITE_IDEMPOTENT, defineTool, issueIdOrKey, maxResults, richText, startAt } from './_define.js';

const visibility = {
  type: 'object',
  description: 'Restrict who sees it, e.g. {"type":"role","value":"Administrators"} or {"type":"group","identifier":"<groupId>"}',
};

// ---- comments ---------------------------------------------------------------

export const listComments = defineTool({
  annotations: READ,
  description:
    'List the comments of an issue (GET /rest/api/3/issue/{issueIdOrKey}/comment). Bodies come back as ADF documents. Offset-paginated ({comments, startAt, maxResults, total}); orderBy "created" (default) or "-created".',
  properties: {
    issueIdOrKey,
    orderBy: { type: 'string', enum: ['created', '-created', '+created'], description: 'Sort order' },
    expand: { type: 'string', description: '"renderedBody" adds an HTML rendering' },
    startAt,
    maxResults,
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/comment`, {
      site,
      params: {
        orderBy: strArg(args, 'orderBy'),
        expand: strArg(args, 'expand'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const getComment = defineTool({
  annotations: READ,
  description: 'Get one comment (GET /rest/api/3/issue/{issueIdOrKey}/comment/{id}). Body is an ADF document.',
  properties: { issueIdOrKey, id: { type: 'string', description: 'Comment id' }, expand: { type: 'string', description: '"renderedBody" adds HTML' } },
  required: ['issueIdOrKey', 'id'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/comment/${pathArg(args, 'id')}`, { site, params: { expand: strArg(args, 'expand') } }),
});

export const addComment = defineTool({
  annotations: WRITE,
  description:
    'Add a comment to an issue (POST /rest/api/3/issue/{issueIdOrKey}/comment). `body` is a plain string (converted to ADF) or an ADF object (for @mentions: {"type":"mention","attrs":{"id":"<accountId>"}}). Visible to everyone with access and notifies watchers/mentioned users; not idempotent. Returns the comment with its id.',
  properties: { issueIdOrKey, body: richText('Comment body'), visibility },
  required: ['issueIdOrKey', 'body'],
  handler: async (args, context, site) => {
    const vis = objArg(args, 'visibility');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/comment`, {
      method: 'POST',
      site,
      body: { body: toAdf('body', args.body), ...(vis ? { visibility: vis } : {}) },
    });
  },
});

export const updateComment = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    'Replace the body of a comment (PUT /rest/api/3/issue/{issueIdOrKey}/comment/{id}). The new body REPLACES the old one entirely (get-comment first if you need to keep part of it). Plain string (converted to ADF) or ADF object. Only the author or an admin can edit.',
  properties: {
    issueIdOrKey,
    id: { type: 'string', description: 'Comment id' },
    body: richText('New comment body'),
    visibility,
    notifyUsers: { type: 'boolean', description: 'Notify watchers (default true)' },
  },
  required: ['issueIdOrKey', 'id', 'body'],
  handler: async (args, context, site) => {
    const vis = objArg(args, 'visibility');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/comment/${pathArg(args, 'id')}`, {
      method: 'PUT',
      site,
      params: { notifyUsers: boolArg(args, 'notifyUsers') },
      body: { body: toAdf('body', args.body), ...(vis ? { visibility: vis } : {}) },
    });
  },
});

export const deleteComment = defineTool({
  annotations: DELETE,
  description: 'Delete a comment (DELETE /rest/api/3/issue/{issueIdOrKey}/comment/{id}). IRREVERSIBLE — there is no restore. Returns {success:true,status:204}.',
  properties: { issueIdOrKey, id: { type: 'string', description: 'Comment id' } },
  required: ['issueIdOrKey', 'id'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/comment/${pathArg(args, 'id')}`, { method: 'DELETE', site }),
});

// ---- attachments ------------------------------------------------------------

export const listAttachments = defineTool({
  annotations: READ,
  description:
    'List the attachments of an issue (GET /rest/api/3/issue/{issueIdOrKey}?fields=attachment, returning only fields.attachment): [{id, filename, mimeType, size, created, author, content (download URL)}]. There is no separate list endpoint in Jira. File CONTENT is not downloadable through this app (the content URL needs a redirect-following browser/session).',
  properties: { issueIdOrKey },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) => {
    const issue = (await jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}`, { site, params: { fields: 'attachment' } })) as {
      key?: string;
      fields?: { attachment?: unknown[] };
    };
    return { issue: issue.key, attachments: issue.fields?.attachment ?? [] };
  },
});

export const getAttachment = defineTool({
  annotations: READ,
  description: 'Attachment metadata (GET /rest/api/3/attachment/{id}): filename, size, mimeType, author, created, content URL.',
  properties: { id: { type: 'string', description: 'Attachment id (from list-attachments)' } },
  required: ['id'],
  handler: async (args, context, site) => jira(context, `/attachment/${pathArg(args, 'id')}`, { site }),
});

export const getAttachmentSettings = defineTool({
  annotations: READ,
  description: 'Whether attachments are enabled on the site and the upload size limit in bytes (GET /rest/api/3/attachment/meta) → {enabled, uploadLimit}. Check before add-attachment.',
  handler: async (_args, context, site) => jira(context, '/attachment/meta', { site }),
});

export const addAttachment = defineTool({
  annotations: WRITE,
  description:
    'Attach a file to an issue (POST /rest/api/3/issue/{issueIdOrKey}/attachments, multipart/form-data with the required X-Atlassian-Token: no-check header — built for you). Provide the file as `contentBase64` (standard base64) plus `filename`. Respect the site upload limit (get-attachment-settings). Needs the "Create attachments" permission. Returns the created attachment(s). Not idempotent: uploading twice creates two attachments.',
  properties: {
    issueIdOrKey,
    filename: { type: 'string', description: 'File name incl. extension, e.g. "report.pdf"' },
    contentBase64: { type: 'string', description: 'File bytes, base64-encoded' },
    mimeType: { type: 'string', description: 'MIME type, e.g. "application/pdf" (default application/octet-stream)' },
  },
  required: ['issueIdOrKey', 'filename', 'contentBase64'],
  handler: async (args, context, site) => {
    const filename = strArg(args, 'filename', true);
    const b64 = strArg(args, 'contentBase64', true).replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new Error('contentBase64 is not valid standard base64.');
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length === 0) throw new Error('contentBase64 decodes to an empty file.');
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: strArg(args, 'mimeType') ?? 'application/octet-stream' }), filename);
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/attachments`, { method: 'POST', site, form });
  },
});

export const deleteAttachment = defineTool({
  annotations: DELETE,
  description: 'Delete an attachment (DELETE /rest/api/3/attachment/{id}). IRREVERSIBLE — the file is gone. Returns {success:true,status:204}.',
  properties: { id: { type: 'string', description: 'Attachment id' } },
  required: ['id'],
  handler: async (args, context, site) => jira(context, `/attachment/${pathArg(args, 'id')}`, { method: 'DELETE', site }),
});

// ---- issue links ------------------------------------------------------------

export const listIssueLinkTypes = defineTool({
  annotations: READ,
  description: 'Issue link types (GET /rest/api/3/issueLinkType): [{id, name, inward, outward}], e.g. Blocks: outward "blocks", inward "is blocked by". Use `name` in link-issues.',
  handler: async (_args, context, site) => jira(context, '/issueLinkType', { site }),
});

export const listIssueLinks = defineTool({
  annotations: READ,
  description: 'Links of one issue (GET /rest/api/3/issue/{issueIdOrKey}?fields=issuelinks, returning only fields.issuelinks): each has an id (for delete-issue-link), a type and an inwardIssue or outwardIssue.',
  properties: { issueIdOrKey },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) => {
    const issue = (await jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}`, { site, params: { fields: 'issuelinks' } })) as {
      key?: string;
      fields?: { issuelinks?: unknown[] };
    };
    return { issue: issue.key, issuelinks: issue.fields?.issuelinks ?? [] };
  },
});

export const linkIssues = defineTool({
  annotations: WRITE,
  description:
    'Link two issues (POST /rest/api/3/issueLink). `type` is a link type NAME from list-issue-link-types. Direction: for "Blocks", inwardIssue is the issue that IS BLOCKED and outwardIssue the issue that BLOCKS it — check the type\'s inward/outward wording. Optional comment (plain string → ADF, or ADF object) is added to the inward issue. Returns {success:true,status:201} (Jira returns no body and no link id: read it back with list-issue-links).',
  properties: {
    type: { type: 'string', description: 'Link type name, e.g. "Blocks"' },
    inwardIssue: { type: 'string', description: 'Inward issue key, e.g. "PROJ-2"' },
    outwardIssue: { type: 'string', description: 'Outward issue key, e.g. "PROJ-1"' },
    comment: richText('Optional comment'),
  },
  required: ['type', 'inwardIssue', 'outwardIssue'],
  handler: async (args, context, site) =>
    jira(context, '/issueLink', {
      method: 'POST',
      site,
      body: {
        type: { name: strArg(args, 'type', true) },
        inwardIssue: { key: strArg(args, 'inwardIssue', true) },
        outwardIssue: { key: strArg(args, 'outwardIssue', true) },
        ...(args.comment !== undefined && args.comment !== null ? { comment: { body: toAdf('comment', args.comment) } } : {}),
      },
    }),
});

export const getIssueLink = defineTool({
  annotations: READ,
  description: 'Get one issue link (GET /rest/api/3/issueLink/{linkId}).',
  properties: { linkId: { type: 'string', description: 'Link id (from list-issue-links)' } },
  required: ['linkId'],
  handler: async (args, context, site) => jira(context, `/issueLink/${pathArg(args, 'linkId')}`, { site }),
});

export const deleteIssueLink = defineTool({
  annotations: DELETE,
  description: 'Remove the link between two issues (DELETE /rest/api/3/issueLink/{linkId}). IRREVERSIBLE (re-create with link-issues). Returns {success:true,status:204}.',
  properties: { linkId: { type: 'string', description: 'Link id (from list-issue-links)' } },
  required: ['linkId'],
  handler: async (args, context, site) => jira(context, `/issueLink/${pathArg(args, 'linkId')}`, { method: 'DELETE', site }),
});

// ---- reference data ---------------------------------------------------------

export const listPriorities = defineTool({
  annotations: READ,
  description:
    'All priorities (GET /rest/api/3/priority): [{id, name, iconUrl}]. Note: Atlassian marks this endpoint deprecated in favour of /priority/search, which needs the admin scope manage:jira-configuration for OAuth; this one works with read:jira-work. Use the priority `id` or `name` in {"priority":{"id":"2"}}. A project may use a priority scheme with fewer priorities: get-create-meta-fields shows the allowed ones.',
  handler: async (_args, context, site) => jira(context, '/priority', { site }),
});

export const listStatuses = defineTool({
  annotations: READ,
  description: 'All issue statuses on the site (GET /rest/api/3/status): [{id, name, statusCategory}]. For a project\'s statuses use get-project-statuses; to MOVE an issue use get-transitions + do-transition.',
  handler: async (_args, context, site) => jira(context, '/status', { site }),
});

export const listResolutions = defineTool({
  annotations: READ,
  description: 'Resolutions (GET /rest/api/3/resolution/search): [{id, name, description}] in {values, isLast}. Used in do-transition fields {"resolution":{"name":"Done"}}. Offset-paginated.',
  properties: { onlyDefault: { type: 'boolean', description: 'Only the default resolution' }, startAt, maxResults },
  handler: async (args, context, site) =>
    jira(context, '/resolution/search', {
      site,
      params: { onlyDefault: boolArg(args, 'onlyDefault'), startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    }),
});

export const listFields = defineTool({
  annotations: READ,
  description:
    'All system and custom fields (GET /rest/api/3/field): [{id, name, custom, schema:{type, custom}, clauseNames}]. This is how you map a human name ("Story Points") to its customfield_NNNNN id and learn its type. Site-wide list; which fields a project/issue type actually accepts is in get-create-meta-fields / get-edit-meta. Not paginated (can be large).',
  handler: async (_args, context, site) => jira(context, '/field', { site }),
});

