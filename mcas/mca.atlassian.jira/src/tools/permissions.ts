import { jira, strArg, strListArg } from '../lib/index.js';
import { READ, defineTool } from './_define.js';

const WHY = 'Use it to answer "can I do this?" BEFORE a write instead of failing at write time.';

export const getMyPermissions = defineTool({
  annotations: READ,
  description:
    `Which permissions the connected user has (GET /rest/api/3/mypermissions). ${WHY} \`permissions\` is a comma-separated list of permission keys (e.g. "CREATE_ISSUES,EDIT_ISSUES,TRANSITION_ISSUES,ASSIGN_ISSUES,DELETE_ISSUES,ADD_COMMENTS,CREATE_ATTACHMENTS,WORK_ON_ISSUES,BROWSE_PROJECTS" — list-permission-keys shows all). ` +
    'Context: pass projectKey/projectId for a project, issueKey/issueId for an issue, or nothing for global. Returns {permissions:{KEY:{havePermission:boolean,...}}}. Issue-level answers can differ from project-level ones (issue security, reporter-only rules).',
  properties: {
    permissions: { type: 'string', description: 'Comma-separated permission keys, e.g. "CREATE_ISSUES,EDIT_ISSUES"' },
    projectKey: { type: 'string', description: 'Project key context' },
    projectId: { type: 'string', description: 'Project id context' },
    issueKey: { type: 'string', description: 'Issue key context' },
    issueId: { type: 'string', description: 'Issue id context' },
  },
  required: ['permissions'],
  handler: async (args, context, site) =>
    jira(context, '/mypermissions', {
      site,
      params: {
        permissions: strArg(args, 'permissions', true),
        projectKey: strArg(args, 'projectKey'),
        projectId: strArg(args, 'projectId'),
        issueKey: strArg(args, 'issueKey'),
        issueId: strArg(args, 'issueId'),
      },
    }),
});

export const listPermissionKeys = defineTool({
  annotations: READ,
  description:
    'Catalogue of all permission keys with their names, descriptions and type (GET /rest/api/3/permissions): the vocabulary for get-my-permissions / check-permissions. Needs the OAuth scope manage:jira-configuration (Atlassian\'s only accepted scope for this read-only list).',
  handler: async (_args, context, site) => jira(context, '/permissions', { site }),
});

export const checkPermissions = defineTool({
  annotations: READ,
  description:
    `Bulk permission check for a user (POST /rest/api/3/permissions/check). ${WHY} \`projectPermissions\`: [{permissions:["EDIT_ISSUES"], projects:[10000], issues:[10001]}] → returns, per permission, which of those projects/issues the user CAN act on. \`globalPermissions\`: ["ADMINISTER","CREATE_SHARED_OBJECTS"]. Default user: the connected account; pass accountId to check someone else (requires Administer Jira). Max 1000 projects and 1000 issues.`,
  properties: {
    accountId: { type: 'string', description: 'User to check (default: the connected user)' },
    globalPermissions: { type: 'array', items: { type: 'string' }, description: 'Global permission keys' },
    projectPermissions: { type: 'array', items: { type: 'object' }, description: '[{"permissions":["EDIT_ISSUES"],"projects":[10000],"issues":[10001]}] — ids are numeric' },
  },
  handler: async (args, context, site) => {
    const globalPermissions = strListArg(args, 'globalPermissions');
    const projectPermissions = args.projectPermissions;
    if (projectPermissions !== undefined && !Array.isArray(projectPermissions)) throw new Error('projectPermissions must be an array of objects.');
    if (!globalPermissions && !projectPermissions) throw new Error('Provide globalPermissions and/or projectPermissions.');
    return jira(context, '/permissions/check', {
      method: 'POST',
      site,
      body: { accountId: strArg(args, 'accountId'), globalPermissions, projectPermissions },
    });
  },
});

export const getPermittedProjects = defineTool({
  annotations: READ,
  description:
    `Projects where the connected user holds given permissions (POST /rest/api/3/permissions/project) → {projects:[{id,key}]}. ${WHY} Example: permissions ["CREATE_ISSUES"] lists the projects the user can create issues in.`,
  properties: { permissions: { type: 'array', items: { type: 'string' }, description: 'Permission keys, e.g. ["CREATE_ISSUES"]' } },
  required: ['permissions'],
  handler: async (args, context, site) =>
    jira(context, '/permissions/project', { method: 'POST', site, body: { permissions: strListArg(args, 'permissions', true) } }),
});

