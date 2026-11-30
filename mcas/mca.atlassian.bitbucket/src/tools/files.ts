import { bitbucket, bitbucketPage, bitbucketRequest, repoPath, encodeRepoFilePath, strArg, intArg, slim } from '../lib/index.js';
import { PAGE_PARAMS, READ, WRITE_ASK, defineTool, repoProps } from './_define.js';

async function mainBranch(ctx: Parameters<typeof bitbucket>[0], base: string): Promise<string> {
  const repo = (await bitbucket(ctx, base)) as { mainbranch?: { name?: string } | null };
  const name = repo.mainbranch?.name;
  if (!name) throw new Error('The repository has no main branch (empty repository?). Pass `ref` explicitly.');
  return name;
}

export const getFileContent = defineTool({
  description:
    'Read a file or list a directory (GET .../src/{ref}/{path}). A file returns {type:"file", path, size, encoding, content} — "utf-8" text, or "base64" when the bytes are binary. A directory returns {type:"directory", values[], has_next_page}. Files over `max_bytes` (default 1 MB) are refused, not truncated. Git-LFS files are not followed (Bitbucket answers with a redirect to Atlassian media storage).',
  annotations: READ,
  properties: {
    ...repoProps,
    path: { type: 'string', description: 'Path in the repository ("" or "/" for the root directory)' },
    ref: { type: 'string', description: 'Branch, tag or commit (default: the repository main branch)' },
    max_bytes: { type: 'number', description: 'Refuse files larger than this (default 1000000, max 5000000)' },
    ...PAGE_PARAMS,
  },
  required: ['repo'],
  handler: async (a, ctx, workspace) => {
    const base = repoPath(workspace, strArg(a, 'repo', true));
    const ref = strArg(a, 'ref') ?? (await mainBranch(ctx, base));
    const path = encodeRepoFilePath(strArg(a, 'path') ?? '');
    const url = `${base}/src/${encodeRepoFilePath(ref)}${path ? `/${path}` : '/'}`;
    const maxBytes = Math.min(intArg(a, 'max_bytes') ?? 1_000_000, 5_000_000);

    if (!path) return { type: 'directory', ...((await bitbucketPage(ctx, url, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') })) as object) };

    const meta = (await bitbucketRequest(ctx, url, { params: { format: 'meta' } })).data as { type?: string; size?: number; path?: string } | null;
    if (!meta || typeof meta !== 'object') throw new Error('Bitbucket returned no metadata for this path.');
    if (meta.type === 'commit_directory') {
      return { type: 'directory', path: meta.path ?? path, ...((await bitbucketPage(ctx, `${url}/`.replace(/\/\/$/, '/'), { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') })) as object) };
    }
    if (meta.type !== 'commit_file') throw new Error(`Unexpected entry type ${JSON.stringify(meta.type)} at this path.`);
    if (typeof meta.size === 'number' && meta.size > maxBytes) {
      throw new Error(`File is ${meta.size} bytes, over max_bytes=${maxBytes}. Raise max_bytes (limit 5000000) or clone the repository.`);
    }
    const res = await bitbucketRequest(ctx, url, { raw: 'base64' });
    if (res.status >= 300) {
      throw new Error(`Bitbucket answered HTTP ${res.status} redirecting to ${res.location ?? 'another host'} (a Git-LFS file); redirects are not followed with your token.`);
    }
    const bytes = Buffer.from(String(res.data), 'base64');
    const binary = bytes.includes(0);
    return {
      type: 'file',
      path: meta.path ?? strArg(a, 'path'),
      ref,
      size: bytes.length,
      encoding: binary ? 'base64' : 'utf-8',
      content: binary ? bytes.toString('base64') : bytes.toString('utf8'),
    };
  },
});

export const createOrUpdateFile = defineTool({
  description:
    'Create or overwrite ONE file and COMMIT it (POST .../src, multipart/form-data — Bitbucket\'s src endpoint is a form post, not a JSON body). This writes a new commit to `branch` immediately (to the main branch when `branch` is omitted: protected branches reject it) and it is not reversible from here. The file field is named after the path; `parent_commit` makes the commit fail if the branch moved. Bitbucket has no blob-sha concept: to update, just send the new content. Returns {commit_url, hash}.',
  annotations: WRITE_ASK,
  properties: {
    ...repoProps,
    path: { type: 'string', description: 'File path in the repository (created if missing, overwritten if present)' },
    content: { type: 'string', description: 'New file content' },
    encoding: { type: 'string', enum: ['utf-8', 'base64'], description: 'How `content` is encoded (default utf-8; use base64 for binary files)' },
    message: { type: 'string', description: 'Commit message' },
    branch: { type: 'string', description: 'Branch to commit to (default: the repository main branch). A new name creates the branch.' },
    parent_commit: { type: 'string', description: 'Expected head commit of the branch; the commit is rejected if the branch has moved' },
    author: { type: 'string', description: 'Commit author as "Name <email>" (default: the connected account)' },
  },
  required: ['repo', 'path', 'content', 'message'],
  handler: async (a, ctx, workspace) => {
    const path = strArg(a, 'path', true).replace(/^\/+/, '');
    encodeRepoFilePath(path); // validates dot segments
    const content = typeof a.content === 'string' ? a.content : (() => { throw new Error('content is required.'); })();
    const encoding = strArg(a, 'encoding') ?? 'utf-8';
    if (encoding !== 'utf-8' && encoding !== 'base64') throw new Error('encoding must be utf-8 or base64.');
    const bytes = encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8');

    const form = new FormData();
    form.append('message', strArg(a, 'message', true));
    const branch = strArg(a, 'branch');
    const parent = strArg(a, 'parent_commit');
    const author = strArg(a, 'author');
    if (branch) form.append('branch', branch);
    if (parent) form.append('parents', parent);
    if (author) form.append('author', author);
    form.append(`/${path}`, new Blob([bytes]), path.split('/').pop() ?? 'file');

    const res = await bitbucketRequest(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/src`, { method: 'POST', form });
    const hash = res.location?.match(/\/commit\/([0-9a-f]+)$/i)?.[1];
    return { success: true, status: res.status, commit_url: res.location, hash: hash ?? null, path, branch: branch ?? null };
  },
});
