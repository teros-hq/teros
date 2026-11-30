import { bitbucket, bitbucketPage, bitbucketRequest, repoPath, encodeRepoFilePath, strArg, intArg, boolArg, slim } from '../lib/index.js';
import { PAGE_PARAMS, READ, defineTool, repoProps } from './_define.js';

const REV_RE = /^[\w.\-/]+$/;
function assertRev(v: string, name: string): string {
  if (!REV_RE.test(v)) throw new Error(`${name} must be a branch, tag or commit hash (letters, digits, ".", "_", "-", "/"); got ${JSON.stringify(v)}.`);
  return v;
}

export const listCommits = defineTool({
  description:
    'List commits (GET .../commits or .../commits/{branch}), newest first. Without `branch` Bitbucket returns commits of ALL branches (like git log --all). `path` restricts to commits touching that file or directory; `exclude` removes everything reachable from a ref.',
  annotations: READ,
  properties: {
    ...repoProps,
    branch: { type: 'string', description: 'Branch, tag or commit to start from (default: all branches)' },
    path: { type: 'string', description: 'Only commits that touched this path' },
    exclude: { type: 'string', description: 'Exclude commits reachable from this branch/tag/commit' },
    ...PAGE_PARAMS,
  },
  required: ['repo'],
  handler: async (a, ctx, workspace) => {
    const branch = strArg(a, 'branch');
    const exclude = strArg(a, 'exclude');
    const base = `${repoPath(workspace, strArg(a, 'repo', true))}/commits`;
    return bitbucketPage(
      ctx,
      branch ? `${base}/${encodeRepoFilePath(assertRev(branch, 'branch'))}` : base,
      { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') },
      { path: strArg(a, 'path'), exclude: exclude ? assertRev(exclude, 'exclude') : undefined },
    );
  },
});

export const getCommit = defineTool({
  description: 'Get one commit (GET .../commit/{hash}): message, author, date, parents. Use list-pr-files / compare-commits for the changed files.',
  annotations: READ,
  properties: { ...repoProps, sha: { type: 'string', description: 'Commit hash (full or short)' } },
  required: ['repo', 'sha'],
  handler: async (a, ctx, workspace) =>
    slim(await bitbucket(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/commit/${encodeURIComponent(assertRev(strArg(a, 'sha', true), 'sha'))}`)),
});

const BASEHEAD = /^([\w.\-/]+)\.\.\.([\w.\-/]+)$/;

export const compareCommits = defineTool({
  description:
    'Compare two refs. `basehead` = `BASE...HEAD` (GitHub format, three dots): returns the changes HEAD introduces relative to the merge base (GET .../diffstat/{HEAD}..{BASE}?topic=true; Bitbucket\'s spec order is the opposite of git diff) as `files`, plus `commits` reachable from HEAD but not BASE. `patch=true` adds the unified diff as text (can be large; truncated at max_patch_chars). No ahead_by/behind_by: Bitbucket does not report them.',
  annotations: READ,
  properties: {
    ...repoProps,
    basehead: { type: 'string', description: 'Comparison range `BASE...HEAD`, e.g. `main...feature/x`' },
    patch: { type: 'boolean', description: 'Also return the unified diff text (default false)' },
    max_patch_chars: { type: 'number', description: 'Truncate the patch at this many characters (default 50000)' },
    ...PAGE_PARAMS,
  },
  required: ['repo', 'basehead'],
  handler: async (a, ctx, workspace) => {
    const m = BASEHEAD.exec(strArg(a, 'basehead', true));
    if (!m) throw new Error('basehead must match `BASE...HEAD` (e.g. `main...feature/x`).');
    const [, base, head] = m;
    const root = repoPath(workspace, strArg(a, 'repo', true));
    const spec = encodeURIComponent(`${head}..${base}`);
    const paging = { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') };
    const files = await bitbucketPage(ctx, `${root}/diffstat/${spec}`, paging, { topic: true });
    const commits = await bitbucketPage(ctx, `${root}/commits/${encodeRepoFilePath(head)}`, paging, { exclude: base });
    const out: Record<string, unknown> = { base, head, files, commits };
    if (boolArg(a, 'patch')) {
      const limit = intArg(a, 'max_patch_chars') ?? 50_000;
      const { data } = await bitbucketRequest(ctx, `${root}/diff/${spec}`, { raw: true, params: { topic: true } });
      const text = String(data ?? '');
      out.patch = text.length > limit ? text.slice(0, limit) : text;
      out.patch_truncated = text.length > limit;
    }
    return out;
  },
});
