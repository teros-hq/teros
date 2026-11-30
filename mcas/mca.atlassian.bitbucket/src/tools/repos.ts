import { bitbucket, bitbucketPage, repoPath, assertSlug, boolArg, strArg, intArg, slim } from '../lib/index.js';
import { PAGE_PARAMS, READ, WRITE_ASK, defineTool, repoProps } from './_define.js';

const FORBIDDEN_Q = /["\\]/;

export const listRepos = defineTool({
  description:
    'List the repositories of a workspace (GET /repositories/{workspace}). Returns {values[], page, pagelen, size, has_next_page}; `links` are dropped, html_url kept. `role` narrows by the connected account\'s role.',
  annotations: READ,
  properties: {
    role: { type: 'string', enum: ['owner', 'admin', 'contributor', 'member'], description: 'Only repositories where the connected account has at least this role' },
    sort: { type: 'string', description: 'Sort field, e.g. "-updated_on" (prefix "-" = descending), "name", "created_on"' },
    ...PAGE_PARAMS,
  },
  handler: async (a, ctx, workspace) => {
    assertSlug(workspace, 'workspace');
    return bitbucketPage(ctx, `/repositories/${encodeURIComponent(workspace)}`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }, {
      role: strArg(a, 'role'),
      sort: strArg(a, 'sort'),
    });
  },
});

export const getRepo = defineTool({
  description: 'Get one repository (GET /repositories/{workspace}/{repo}): description, privacy, main branch, size, project, html_url.',
  annotations: READ,
  properties: repoProps,
  required: ['repo'],
  handler: async (a, ctx, workspace) => slim(await bitbucket(ctx, repoPath(workspace, strArg(a, 'repo', true)))),
});

export const createRepo = defineTool({
  description:
    'Create a repository (POST /repositories/{workspace}/{repo}). Creates a NEW repository in the workspace right away (private by default); it can only be deleted by a workspace admin. The slug in the URL is `repo`; `name` is the display name. If no project is given Bitbucket assigns the oldest project of the workspace.',
  annotations: WRITE_ASK,
  properties: {
    repo: { type: 'string', description: 'Repository slug to create (lowercase letters, digits, "-", "_", ".")' },
    name: { type: 'string', description: 'Display name (default: the slug)' },
    description: { type: 'string', description: 'Repository description' },
    is_private: { type: 'boolean', description: 'Private repository (default true)' },
    project_key: { type: 'string', description: 'Project key (e.g. "MARS") to put the repository in' },
    scm: { type: 'string', enum: ['git'], description: 'Version control system (Bitbucket Cloud only creates git repositories now; default git)' },
  },
  required: ['repo'],
  handler: async (a, ctx, workspace) => {
    const repo = strArg(a, 'repo', true);
    const project = strArg(a, 'project_key');
    return slim(
      await bitbucket(ctx, repoPath(workspace, repo), {
        method: 'POST',
        body: {
          scm: 'git',
          name: strArg(a, 'name'),
          description: strArg(a, 'description'),
          is_private: boolArg(a, 'is_private') ?? true,
          project: project ? { key: project } : undefined,
        },
      }),
    );
  },
});

export const searchRepos = defineTool({
  description:
    'Search repositories BY NAME OR DESCRIPTION inside one workspace (GET /repositories/{workspace} with a q filter). Bitbucket has no cross-workspace repository search in the public API. Substring, case-insensitive. Returns the same page shape as list-repos.',
  annotations: READ,
  properties: {
    query: { type: 'string', description: 'Text to look for in the repository name or description (no double quotes or backslashes)' },
    sort: { type: 'string', description: 'Sort field, e.g. "-updated_on"' },
    ...PAGE_PARAMS,
  },
  required: ['query'],
  handler: async (a, ctx, workspace) => {
    assertSlug(workspace, 'workspace');
    const query = strArg(a, 'query', true);
    if (FORBIDDEN_Q.test(query)) throw new Error('query must not contain double quotes or backslashes (Bitbucket filter syntax).');
    return bitbucketPage(ctx, `/repositories/${encodeURIComponent(workspace)}`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }, {
      q: `(name ~ "${query}" OR description ~ "${query}")`,
      sort: strArg(a, 'sort'),
    });
  },
});
