import { boolArg, intArg, jira, pathArg, strArg, strListArg } from '../lib/index.js';
import { DELETE, READ, WRITE, WRITE_IDEMPOTENT, defineTool, maxResults, startAt } from './_define.js';

const projectIdOrKey = { type: 'string', description: 'Project key (e.g. "PROJ") or numeric id' };

export const listProjects = defineTool({
  annotations: READ,
  description:
    'List/search projects visible to the user (GET /rest/api/3/project/search). Offset-paginated ({values, startAt, maxResults, total, isLast}). Filter by `query` (matches key or name), `keys`, `typeKey`, `status`. `action` limits to projects where the user can "view", "browse", "edit" or "create" issues.',
  properties: {
    query: { type: 'string', description: 'Substring of the project key or name' },
    keys: { type: 'array', items: { type: 'string' }, description: 'Only these project keys' },
    typeKey: { type: 'string', description: 'software, service_desk or business' },
    status: { type: 'array', items: { type: 'string' }, description: 'live, archived, deleted' },
    action: { type: 'string', enum: ['view', 'browse', 'edit', 'create'], description: 'Only projects where the user has this permission' },
    orderBy: { type: 'string', description: 'category, key, name, owner, issueCount, lastIssueUpdatedTime… (prefix - for descending)' },
    expand: { type: 'string', description: 'description, projectKeys, lead, issueTypes, url, insight' },
    startAt,
    maxResults,
  },
  handler: async (args, context, site) =>
    jira(context, '/project/search', {
      site,
      params: {
        query: strArg(args, 'query'),
        keys: strListArg(args, 'keys'),
        typeKey: strArg(args, 'typeKey'),
        status: strListArg(args, 'status'),
        action: strArg(args, 'action'),
        orderBy: strArg(args, 'orderBy'),
        expand: strArg(args, 'expand'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const getProject = defineTool({
  annotations: READ,
  description:
    'Get one project (GET /rest/api/3/project/{projectIdOrKey}): id, key, name, lead, project type, style (classic vs team-managed), issueTypes. Use expand "issueTypes,lead,description".',
  properties: { projectIdOrKey, expand: { type: 'string', description: 'description, issueTypes, lead, projectKeys, issueTypeHierarchy' } },
  required: ['projectIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/project/${pathArg(args, 'projectIdOrKey')}`, { site, params: { expand: strArg(args, 'expand') } }),
});

export const getProjectIssueTypes = defineTool({
  annotations: READ,
  description:
    'Issue types available in a project (GET /rest/api/3/issuetype/project?projectId=). Takes the numeric project ID (get it from get-project / list-projects). To know which types you can CREATE and their fields use get-create-meta-issue-types + get-create-meta-fields (the v3 replacement of the deprecated /issue/createmeta).',
  properties: {
    projectId: { type: 'number', description: 'Numeric project id' },
    level: { type: 'number', description: 'Hierarchy level filter: -1 subtask, 0 base, 1 epic' },
  },
  required: ['projectId'],
  handler: async (args, context, site) =>
    jira(context, '/issuetype/project', { site, params: { projectId: intArg(args, 'projectId', true), level: intArg(args, 'level') } }),
});

export const getProjectStatuses = defineTool({
  annotations: READ,
  description:
    'Statuses of a project grouped by issue type (GET /rest/api/3/project/{projectIdOrKey}/statuses): [{id, name, statuses:[{id,name,statusCategory}]}]. Not paginated. Statuses are NOT transitions — use get-transitions to move an issue.',
  properties: { projectIdOrKey },
  required: ['projectIdOrKey'],
  handler: async (args, context, site) => jira(context, `/project/${pathArg(args, 'projectIdOrKey')}/statuses`, { site }),
});

export const listProjectRoles = defineTool({
  annotations: READ,
  description:
    'Roles defined in a project (GET /rest/api/3/project/{projectIdOrKey}/role): a map {roleName: roleUrl}. The numeric role id is the last segment of the URL; pass it to get-project-role for the members.',
  properties: { projectIdOrKey },
  required: ['projectIdOrKey'],
  handler: async (args, context, site) => jira(context, `/project/${pathArg(args, 'projectIdOrKey')}/role`, { site }),
});

export const getProjectRole = defineTool({
  annotations: READ,
  description: 'Members (actors: users and groups) of one project role (GET /rest/api/3/project/{projectIdOrKey}/role/{id}).',
  properties: { projectIdOrKey, id: { type: 'number', description: 'Role id (from list-project-roles)' }, excludeInactiveUsers: { type: 'boolean', description: 'Skip inactive users' } },
  required: ['projectIdOrKey', 'id'],
  handler: async (args, context, site) =>
    jira(context, `/project/${pathArg(args, 'projectIdOrKey')}/role/${intArg(args, 'id', true)}`, {
      site,
      params: { excludeInactiveUsers: boolArg(args, 'excludeInactiveUsers') },
    }),
});

// ---- versions ---------------------------------------------------------------

const versionProps = {
  name: { type: 'string', description: 'Version name (unique in the project)' },
  description: { type: 'string', description: 'Description' },
  startDate: { type: 'string', description: 'Start date yyyy-MM-dd' },
  releaseDate: { type: 'string', description: 'Release date yyyy-MM-dd' },
  released: { type: 'boolean', description: 'Mark as released' },
  archived: { type: 'boolean', description: 'Mark as archived' },
};

function versionBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of ['name', 'description', 'startDate', 'releaseDate'] as const) {
    const v = strArg(args, k);
    if (v !== undefined) body[k] = v;
  }
  for (const k of ['released', 'archived'] as const) {
    const v = boolArg(args, k);
    if (v !== undefined) body[k] = v;
  }
  return body;
}

export const listProjectVersions = defineTool({
  annotations: READ,
  description:
    'List the versions (releases) of a project (GET /rest/api/3/project/{projectIdOrKey}/version). Offset-paginated ({values, total, isLast}); filter with `query` and `status` (released, unreleased, archived).',
  properties: {
    projectIdOrKey,
    query: { type: 'string', description: 'Substring of name or description' },
    status: { type: 'string', description: 'Comma-separated: released, unreleased, archived' },
    orderBy: { type: 'string', description: 'name, releaseDate, sequence, startDate, description (prefix - for descending)' },
    expand: { type: 'string', description: 'issuesstatus, operations' },
    startAt,
    maxResults,
  },
  required: ['projectIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/project/${pathArg(args, 'projectIdOrKey')}/version`, {
      site,
      params: {
        query: strArg(args, 'query'),
        status: strArg(args, 'status'),
        orderBy: strArg(args, 'orderBy'),
        expand: strArg(args, 'expand'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const getVersion = defineTool({
  annotations: READ,
  description: 'Get one version (GET /rest/api/3/version/{id}).',
  properties: { id: { type: 'string', description: 'Version id' }, expand: { type: 'string', description: 'operations, issuesstatus' } },
  required: ['id'],
  handler: async (args, context, site) => jira(context, `/version/${pathArg(args, 'id')}`, { site, params: { expand: strArg(args, 'expand') } }),
});

export const createVersion = defineTool({
  annotations: WRITE,
  description:
    'Create a version in a project (POST /rest/api/3/version). Needs the project numeric `projectId` (from get-project) and a unique `name`. Requires the project-admin scope manage:jira-project and the "Administer Projects" permission.',
  properties: { projectId: { type: 'number', description: 'Numeric project id' }, ...versionProps },
  required: ['projectId', 'name'],
  handler: async (args, context, site) =>
    jira(context, '/version', { method: 'POST', site, body: { ...versionBody(args), projectId: intArg(args, 'projectId', true) } }),
});

export const updateVersion = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    'Update a version (PUT /rest/api/3/version/{id}): rename, set dates, release (released=true) or archive. Send only the fields that change. `moveUnfixedIssuesTo` (version id) is applied when releasing: unresolved issues move to that version.',
  properties: {
    id: { type: 'string', description: 'Version id' },
    ...versionProps,
    moveUnfixedIssuesTo: { type: 'string', description: 'Version id that receives unresolved issues when releasing' },
  },
  required: ['id'],
  handler: async (args, context, site) => {
    const body = versionBody(args);
    const move = strArg(args, 'moveUnfixedIssuesTo');
    if (move !== undefined) body.moveUnfixedIssuesTo = move;
    if (Object.keys(body).length === 0) throw new Error('Nothing to update: provide at least one field.');
    return jira(context, `/version/${pathArg(args, 'id')}`, { method: 'PUT', site, body });
  },
});

export const deleteVersion = defineTool({
  annotations: DELETE,
  description:
    'Delete a version (POST /rest/api/3/version/{id}/removeAndSwap — the non-deprecated delete). IRREVERSIBLE. Issues that use the version are re-pointed: `moveFixIssuesTo` receives issues whose Fix Version was this one, `moveAffectedIssuesTo` those whose Affects Version was this one; omit a target to simply remove the version from those issues. Returns {success:true,status:204}.',
  properties: {
    id: { type: 'string', description: 'Version id to delete' },
    moveFixIssuesTo: { type: 'number', description: 'Version id to move Fix-Version issues to (omit = remove)' },
    moveAffectedIssuesTo: { type: 'number', description: 'Version id to move Affects-Version issues to (omit = remove)' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    jira(context, `/version/${pathArg(args, 'id')}/removeAndSwap`, {
      method: 'POST',
      site,
      body: { moveFixIssuesTo: intArg(args, 'moveFixIssuesTo'), moveAffectedIssuesTo: intArg(args, 'moveAffectedIssuesTo') },
    }),
});

// ---- components -------------------------------------------------------------

const assigneeType = {
  type: 'string',
  enum: ['PROJECT_DEFAULT', 'COMPONENT_LEAD', 'PROJECT_LEAD', 'UNASSIGNED'],
  description: 'Default assignee rule for issues in this component',
};

function componentBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of ['name', 'description', 'leadAccountId', 'assigneeType'] as const) {
    const v = strArg(args, k);
    if (v !== undefined) body[k] = v;
  }
  return body;
}

export const listProjectComponents = defineTool({
  annotations: READ,
  description:
    'List the components of a project (GET /rest/api/3/project/{projectIdOrKey}/component). Offset-paginated ({values, total, isLast}); `query` filters by name.',
  properties: {
    projectIdOrKey,
    query: { type: 'string', description: 'Substring of the component name' },
    orderBy: { type: 'string', description: 'name, description, issueCount, lead (prefix - for descending)' },
    startAt,
    maxResults,
  },
  required: ['projectIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/project/${pathArg(args, 'projectIdOrKey')}/component`, {
      site,
      params: {
        query: strArg(args, 'query'),
        orderBy: strArg(args, 'orderBy'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const getComponent = defineTool({
  annotations: READ,
  description: 'Get one component (GET /rest/api/3/component/{id}).',
  properties: { id: { type: 'string', description: 'Component id' } },
  required: ['id'],
  handler: async (args, context, site) => jira(context, `/component/${pathArg(args, 'id')}`, { site }),
});

export const createComponent = defineTool({
  annotations: WRITE,
  description:
    'Create a component (POST /rest/api/3/component). `project` is the project KEY (string). Optional lead (accountId) and default assignee rule. Requires manage:jira-project and the "Administer Projects" permission.',
  properties: {
    project: { type: 'string', description: 'Project key, e.g. "PROJ"' },
    name: { type: 'string', description: 'Component name (unique in the project)' },
    description: { type: 'string', description: 'Description' },
    leadAccountId: { type: 'string', description: 'accountId of the component lead' },
    assigneeType,
  },
  required: ['project', 'name'],
  handler: async (args, context, site) =>
    jira(context, '/component', { method: 'POST', site, body: { ...componentBody(args), project: strArg(args, 'project', true) } }),
});

export const updateComponent = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description: 'Update a component (PUT /rest/api/3/component/{id}). Send only the fields that change.',
  properties: {
    id: { type: 'string', description: 'Component id' },
    name: { type: 'string', description: 'New name' },
    description: { type: 'string', description: 'New description' },
    leadAccountId: { type: 'string', description: 'accountId of the new lead' },
    assigneeType,
  },
  required: ['id'],
  handler: async (args, context, site) => {
    const body = componentBody(args);
    if (Object.keys(body).length === 0) throw new Error('Nothing to update: provide at least one field.');
    return jira(context, `/component/${pathArg(args, 'id')}`, { method: 'PUT', site, body });
  },
});

export const deleteComponent = defineTool({
  annotations: DELETE,
  description:
    'Delete a component (DELETE /rest/api/3/component/{id}). IRREVERSIBLE. Issues in the component are moved to `moveIssuesTo` (another component id) or, when omitted, simply lose the component. Returns {success:true,status:204}.',
  properties: {
    id: { type: 'string', description: 'Component id to delete' },
    moveIssuesTo: { type: 'string', description: 'Component id that receives the issues (omit = issues lose the component)' },
  },
  required: ['id'],
  handler: async (args, context, site) =>
    jira(context, `/component/${pathArg(args, 'id')}`, { method: 'DELETE', site, params: { moveIssuesTo: strArg(args, 'moveIssuesTo') } }),
});

