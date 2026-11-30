import { confluence, idArg, intArg, strArg, strListArg } from '../lib/index.js';
import { READ, WRITE_IDEMPOTENT, cursor, defineTool, idParam, limit } from './_define.js';

const V1_NOTE = 'Confluence REST v2 can only READ labels, so adding/removing uses the v1 content-label endpoints (same content id for pages and blogposts).';

function validateLabel(name: string): string {
  if (/\s/.test(name)) throw new Error(`Label ${JSON.stringify(name)} contains whitespace; Confluence labels cannot (use "-" or "_").`);
  if (name.length > 255) throw new Error('Label is longer than 255 characters.');
  return name;
}

export const listPageLabels = defineTool({
  annotations: READ,
  description: 'Labels of a page (GET /wiki/api/v2/pages/{id}/labels): [{id,name,prefix}]. Filter by `prefix` (global, my, team, system). Cursor-paginated.',
  properties: { id: idParam('Page id'), prefix: { type: 'string', enum: ['my', 'team', 'global', 'system'], description: 'Label prefix filter' }, limit, cursor },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/pages/${idArg(args, 'id')}/labels`, {
      site,
      params: { prefix: strArg(args, 'prefix'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

export const listBlogpostLabels = defineTool({
  annotations: READ,
  description: 'Labels of a blogpost (GET /wiki/api/v2/blogposts/{id}/labels): [{id,name,prefix}]. Cursor-paginated.',
  properties: { id: idParam('Blogpost id'), prefix: { type: 'string', enum: ['my', 'team', 'global', 'system'], description: 'Label prefix filter' }, limit, cursor },
  required: ['id'],
  handler: async (args, context, site) =>
    confluence(context, `/blogposts/${idArg(args, 'id')}/labels`, {
      site,
      params: { prefix: strArg(args, 'prefix'), limit: intArg(args, 'limit'), cursor: strArg(args, 'cursor') },
    }),
});

export const addLabels = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    `Add labels to a page or blogpost (POST /wiki/rest/api/content/{id}/label — **v1**). ${V1_NOTE} ` +
    'ADDITIVE: existing labels stay. Adding a label the content already has is harmless. Labels are lowercase tokens without spaces (Confluence lowercases them); they are added with the "global" prefix. Returns the content\'s full label list ({results:[{prefix,name,id}]}).',
  properties: {
    id: idParam('Page or blogpost id'),
    labels: { type: 'array', items: { type: 'string' }, description: 'Label names, e.g. ["runbook","q4-planning"]' },
  },
  required: ['id', 'labels'],
  handler: async (args, context, site) => {
    const names = strListArg(args, 'labels', true).map(validateLabel);
    return confluence(context, `/content/${idArg(args, 'id')}/label`, {
      api: 'v1',
      method: 'POST',
      site,
      body: names.map((name) => ({ prefix: 'global', name })),
    });
  },
});

export const removeLabel = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    `Remove ONE label from a page or blogpost (DELETE /wiki/rest/api/content/{id}/label?name= — **v1**; the query-parameter variant is used because it also works for names containing "/"). ${V1_NOTE} ` +
    'Only the named label is removed; re-adding it with add-labels restores it. Labels cannot be removed from archived content. Returns the remaining labels.',
  properties: { id: idParam('Page or blogpost id'), name: { type: 'string', description: 'Label name to remove' } },
  required: ['id', 'name'],
  handler: async (args, context, site) =>
    confluence(context, `/content/${idArg(args, 'id')}/label`, {
      api: 'v1',
      method: 'DELETE',
      site,
      params: { name: validateLabel(strArg(args, 'name', true)) },
    }),
});
