import { boolArg, intArg, jira, strArg, strListArg } from '../lib/index.js';
import { READ, defineTool, maxResults, startAt } from './_define.js';

const EMAIL_PRIVACY =
  'Atlassian privacy (GDPR) hides email addresses by default: a user\'s emailAddress is usually ABSENT from responses and email lookups return nothing even for existing users.';

export const getMyself = defineTool({
  annotations: READ,
  description:
    'The connected Atlassian user in Jira (GET /rest/api/3/myself): accountId, displayName, timeZone, locale, active. Call this to learn your own accountId (needed for "assignee = currentUser()"-style actions, assign-issue, watchers). ' + EMAIL_PRIVACY,
  properties: { expand: { type: 'string', description: 'groups, applicationRoles' } },
  handler: async (args, context, site) => jira(context, '/myself', { site, params: { expand: strArg(args, 'expand') } }),
});

export const getUser = defineTool({
  annotations: READ,
  description:
    'Get a user by accountId (GET /rest/api/3/user?accountId=). ONLY accountId is supported — usernames and user keys were removed from Jira Cloud, and there is NO lookup by email address. ' +
    EMAIL_PRIVACY + ' To find someone by name use search-users.',
  properties: { accountId: { type: 'string', description: 'Atlassian accountId (e.g. "5b10ac8d82e05b22cc7d4ef5")' }, expand: { type: 'string', description: 'groups, applicationRoles' } },
  required: ['accountId'],
  handler: async (args, context, site) =>
    jira(context, '/user', { site, params: { accountId: strArg(args, 'accountId', true), expand: strArg(args, 'expand') } }),
});

export const searchUsers = defineTool({
  annotations: READ,
  description:
    'Find users by display name (GET /rest/api/3/user/search?query=). Matches the display name; it matches email addresses ONLY where the user made their email visible, which by default (GDPR privacy) is almost never. ' +
    'Therefore searching by email can return an EMPTY list for a user that exists — this tool fails explicitly in that case instead of reporting "no such user". Returns accountIds to use with assign-issue, add-watcher, etc. Offset-paginated (array, no total).',
  properties: {
    query: { type: 'string', description: 'Display-name fragment, e.g. "maria"' },
    startAt,
    maxResults,
  },
  required: ['query'],
  handler: async (args, context, site) => {
    const query = strArg(args, 'query', true);
    const result = await jira(context, '/user/search', {
      site,
      params: { query, startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    });
    if (query.includes('@') && Array.isArray(result) && result.length === 0) {
      throw new Error(
        `No user returned for email-like query ${JSON.stringify(query)}. This does NOT prove the user does not exist: Atlassian hides email addresses by default (GDPR privacy settings), so email search is unreliable on Jira Cloud. Search by display name instead, or get the accountId from the person (profile URL …/people/<accountId>) or from an issue/comment they appear in.`,
      );
    }
    return result;
  },
});

export const bulkGetUsers = defineTool({
  annotations: READ,
  description: 'Get several users by accountId in one call (GET /rest/api/3/user/bulk?accountId=…&accountId=…). Up to 200 accountIds; offset-paginated ({values, isLast}).',
  properties: {
    accountIds: { type: 'array', items: { type: 'string' }, description: 'accountIds to fetch' },
    startAt,
    maxResults,
  },
  required: ['accountIds'],
  handler: async (args, context, site) => {
    const ids = strListArg(args, 'accountIds', true);
    if (ids.length > 200) throw new Error(`accountIds has ${ids.length} entries; Jira accepts at most 200.`);
    return jira(context, '/user/bulk', {
      site,
      params: { accountId: ids, startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    });
  },
});

export const findAssignableUsers = defineTool({
  annotations: READ,
  description:
    'Users who CAN be assigned in a project or to an issue (GET /rest/api/3/user/assignable/search). Provide `project` (key) or `issueKey`. Use it before assign-issue to avoid "user is not assignable" errors. `query` filters by display name.',
  properties: {
    project: { type: 'string', description: 'Project key' },
    issueKey: { type: 'string', description: 'Issue key (alternative to project)' },
    query: { type: 'string', description: 'Display-name fragment' },
    startAt,
    maxResults,
  },
  handler: async (args, context, site) => {
    const project = strArg(args, 'project');
    const issueKey = strArg(args, 'issueKey');
    if (!project && !issueKey) throw new Error('Provide `project` or `issueKey`.');
    return jira(context, '/user/assignable/search', {
      site,
      params: { project, issueKey, query: strArg(args, 'query'), startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    });
  },
});

export const findGroups = defineTool({
  annotations: READ,
  description:
    'Find groups by name fragment (GET /rest/api/3/groups/picker): {groups:[{name, groupId, html}], total}. Use `groupId` (stable) rather than the name (groups can be renamed) in later calls.',
  properties: {
    query: { type: 'string', description: 'Group-name fragment' },
    exclude: { type: 'array', items: { type: 'string' }, description: 'groupIds to exclude' },
    caseInsensitive: { type: 'boolean', description: 'Case-insensitive match' },
    maxResults,
  },
  handler: async (args, context, site) =>
    jira(context, '/groups/picker', {
      site,
      params: {
        query: strArg(args, 'query'),
        excludeId: strListArg(args, 'exclude'),
        caseInsensitive: boolArg(args, 'caseInsensitive'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const bulkGetGroups = defineTool({
  annotations: READ,
  description: 'Get groups by id or name (GET /rest/api/3/group/bulk). Offset-paginated ({values, isLast}); with no filter lists all groups.',
  properties: {
    groupIds: { type: 'array', items: { type: 'string' }, description: 'Group ids' },
    groupNames: { type: 'array', items: { type: 'string' }, description: 'Group names' },
    startAt,
    maxResults,
  },
  handler: async (args, context, site) =>
    jira(context, '/group/bulk', {
      site,
      params: {
        groupId: strListArg(args, 'groupIds'),
        groupName: strListArg(args, 'groupNames'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const getGroupMembers = defineTool({
  annotations: READ,
  description:
    'List the members of a group (GET /rest/api/3/group/member). Provide `groupId` (preferred) or `groupName`. Offset-paginated ({values, isLast}). Needs the "Browse users and groups" permission and the OAuth scope manage:jira-configuration (the only scope Atlassian accepts for this endpoint) — a 403/401 here usually means that scope was not granted on reconnect. ' +
    EMAIL_PRIVACY,
  properties: {
    groupId: { type: 'string', description: 'Group id (from find-groups)' },
    groupName: { type: 'string', description: 'Group name (alternative to groupId)' },
    includeInactiveUsers: { type: 'boolean', description: 'Include inactive users (default false)' },
    startAt,
    maxResults,
  },
  handler: async (args, context, site) => {
    const groupId = strArg(args, 'groupId');
    const groupname = strArg(args, 'groupName');
    if ((groupId === undefined) === (groupname === undefined)) throw new Error('Provide exactly one of `groupId` or `groupName`.');
    return jira(context, '/group/member', {
      site,
      params: {
        groupId,
        groupname,
        includeInactiveUsers: boolArg(args, 'includeInactiveUsers'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    });
  },
});
