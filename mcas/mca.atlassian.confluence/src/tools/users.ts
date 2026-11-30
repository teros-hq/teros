import { confluence, intArg, strArg, strListArg } from '../lib/index.js';
import { READ, defineTool } from './_define.js';

const PRIVACY =
  'Atlassian privacy settings can hide email, profile picture and sometimes display name: those fields may be null/absent for users who restricted them.';

export const getCurrentUser = defineTool({
  annotations: READ,
  description:
    'The connected Atlassian user in Confluence (GET /wiki/rest/api/user/current — **v1**: v2 has no "me" endpoint): accountId, displayName, publicName, type, email (if visible). Use the accountId in CQL (`creator = "<accountId>"`) or to recognise your own comments. ' + PRIVACY,
  properties: { expand: { type: 'string', description: 'v1 expand, e.g. "operations" or "personalSpace"' } },
  handler: async (args, context, site) => confluence(context, '/user/current', { api: 'v1', site, params: { expand: strArg(args, 'expand') } }),
});

export const getUser = defineTool({
  annotations: READ,
  description:
    'Get one user by accountId (GET /wiki/rest/api/user?accountId= — **v1**). ONLY accountId works: usernames and user keys were removed from Confluence Cloud and there is no lookup by email. For several users at once use get-users-bulk (v2). ' + PRIVACY,
  properties: { accountId: { type: 'string', description: 'Atlassian accountId, e.g. "5b10ac8d82e05b22cc7d4ef5" (from page.ownerId, version.authorId, comments…)' }, expand: { type: 'string', description: 'v1 expand' } },
  required: ['accountId'],
  handler: async (args, context, site) =>
    confluence(context, '/user', { api: 'v1', site, params: { accountId: strArg(args, 'accountId', true), expand: strArg(args, 'expand') } }),
});

export const getUsersBulk = defineTool({
  annotations: READ,
  description:
    'Resolve several accountIds to users in one call (POST /wiki/api/v2/users-bulk — a read despite the POST; v2). Returns {results:[{accountId,displayName,publicName,email,…}]}. Typical use: turn the ownerId / authorId values of pages and versions into names. ' + PRIVACY,
  properties: { accountIds: { type: 'array', items: { type: 'string' }, description: 'accountIds to resolve' } },
  required: ['accountIds'],
  handler: async (args, context, site) =>
    confluence(context, '/users-bulk', { method: 'POST', site, body: { accountIds: strListArg(args, 'accountIds', true) } }),
});

export const searchUsers = defineTool({
  annotations: READ,
  description:
    'Find users by name (GET /wiki/rest/api/search/user?cql=user.fullname~"…" — **v1**; the general /search endpoint no longer accepts user CQL fields). Matches the DISPLAY NAME (substring); email matching works only where the user made their email visible (almost never), so an empty result does NOT prove a person does not exist. ' +
    'Returns {results:[{user:{accountId,displayName,…}, title, url}], start, limit, size}. ' + PRIVACY,
  properties: {
    query: { type: 'string', description: 'Display-name fragment, e.g. "maria"' },
    limit: { type: 'number', description: 'Max results (default 25)' },
    start: { type: 'number', description: 'Offset of the first result (default 0)' },
  },
  required: ['query'],
  handler: async (args, context, site) => {
    const query = strArg(args, 'query', true);
    // CQL string literal: escape backslashes and double quotes so a name can never inject CQL.
    const literal = query.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return confluence(context, '/search/user', {
      api: 'v1',
      site,
      params: { cql: `user.fullname ~ "${literal}"`, limit: intArg(args, 'limit'), start: intArg(args, 'start') },
    });
  },
});
