import { bitbucket, bitbucketPage, repoPath, encodeRepoFilePath, strArg, intArg, slim } from '../lib/index.js';
import { PAGE_PARAMS, READ, WRITE, defineTool, repoProps } from './_define.js';

export const listBranches = defineTool({
  description: 'List branches (GET /repositories/{workspace}/{repo}/refs/branches). Each item has name and target.hash. `query` filters by name substring.',
  annotations: READ,
  properties: {
    ...repoProps,
    query: { type: 'string', description: 'Branch name substring (no double quotes or backslashes)' },
    sort: { type: 'string', description: 'Sort field, e.g. "-target.date" (default: name)' },
    ...PAGE_PARAMS,
  },
  required: ['repo'],
  handler: async (a, ctx, workspace) => {
    const query = strArg(a, 'query');
    if (query && /["\\]/.test(query)) throw new Error('query must not contain double quotes or backslashes (Bitbucket filter syntax).');
    return bitbucketPage(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/refs/branches`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }, {
      q: query ? `name ~ "${query}"` : undefined,
      sort: strArg(a, 'sort'),
    });
  },
});

export const getBranch = defineTool({
  description: 'Get one branch (GET .../refs/branches/{name}): name and the head commit (target.hash, message, author, date).',
  annotations: READ,
  properties: { ...repoProps, branch: { type: 'string', description: 'Branch name (slashes allowed, e.g. "feature/x")' } },
  required: ['repo', 'branch'],
  handler: async (a, ctx, workspace) =>
    slim(await bitbucket(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/refs/branches/${encodeRepoFilePath(strArg(a, 'branch', true))}`)),
});

export const createBranch = defineTool({
  description:
    'Create a branch (POST .../refs/branches) at the head of `from_branch`, or at an exact commit with `target_hash`. If neither is given the repository main branch is used (resolved with GET repo, not guessed). Bitbucket takes the commit hash, not a ref name, so the head is looked up first.',
  annotations: WRITE,
  properties: {
    ...repoProps,
    branch: { type: 'string', description: 'New branch name (no "refs/heads/" prefix)' },
    from_branch: { type: 'string', description: 'Branch to branch from (default: the repository main branch)' },
    target_hash: { type: 'string', description: 'Exact commit hash to branch from (alternative to from_branch)' },
  },
  required: ['repo', 'branch'],
  handler: async (a, ctx, workspace) => {
    const base = repoPath(workspace, strArg(a, 'repo', true));
    const branch = strArg(a, 'branch', true);
    const fromBranch = strArg(a, 'from_branch');
    let hash = strArg(a, 'target_hash');
    if (hash && fromBranch) throw new Error('Pass either from_branch or target_hash, not both.');
    if (!hash) {
      let name = fromBranch;
      if (!name) {
        const repo = (await bitbucket(ctx, base)) as { mainbranch?: { name?: string } | null };
        name = repo.mainbranch?.name;
        if (!name) throw new Error('The repository has no main branch (empty repository?). Pass target_hash explicitly.');
      }
      const head = (await bitbucket(ctx, `${base}/refs/branches/${encodeRepoFilePath(name)}`)) as { target?: { hash?: string } };
      hash = head.target?.hash;
      if (!hash) throw new Error(`Could not resolve the head commit of branch ${JSON.stringify(name)}.`);
    }
    return slim(await bitbucket(ctx, `${base}/refs/branches`, { method: 'POST', body: { name: branch, target: { hash } } }));
  },
});
