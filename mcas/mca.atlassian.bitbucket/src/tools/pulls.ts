import {
  bitbucket,
  bitbucketPage,
  bitbucketRequest,
  repoPath,
  strArg,
  intArg,
  boolArg,
  strListArg,
  objArg,
  slim,
} from '../lib/index.js';
import type { Args } from '../lib/index.js';
import { PAGE_PARAMS, READ, WRITE, WRITE_ASK, defineTool, repoProps } from './_define.js';

const prNumber = { type: 'number', description: 'Pull request id (the number in bitbucket.org/<workspace>/<repo>/pull-requests/<id>)' };

function prPath(workspace: string, a: Args): string {
  return `${repoPath(workspace, strArg(a, 'repo', true))}/pullrequests/${intArg(a, 'pull_number', true)}`;
}

const STATES: Record<string, string[]> = {
  open: ['OPEN'],
  closed: ['MERGED', 'DECLINED', 'SUPERSEDED'],
  all: ['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'],
};

export const listPulls = defineTool({
  description:
    'List pull requests (GET .../pullrequests). `state` maps GitHub\'s open/closed/all onto Bitbucket\'s OPEN / MERGED+DECLINED+SUPERSEDED / all four (default open). Returns {values[], page, pagelen, size, has_next_page}.',
  annotations: READ,
  properties: {
    ...repoProps,
    state: { type: 'string', enum: ['open', 'closed', 'all'], description: 'Filter by state (default: open)' },
    query: { type: 'string', description: 'Raw Bitbucket filter expression, e.g. `author.uuid="{...}"` or `title ~ "fix"`' },
    sort: { type: 'string', description: 'Sort field, e.g. "-updated_on" (default: -created_on is NOT assumed; Bitbucket default applies)' },
    ...PAGE_PARAMS,
  },
  required: ['repo'],
  handler: async (a, ctx, workspace) => {
    const state = strArg(a, 'state') ?? 'open';
    const states = STATES[state];
    if (!states) throw new Error('state must be one of open, closed, all.');
    return bitbucketPage(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/pullrequests`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }, {
      state: states,
      q: strArg(a, 'query'),
      sort: strArg(a, 'sort'),
    });
  },
});

export const getPull = defineTool({
  description: 'Get one pull request (GET .../pullrequests/{id}): title, description, state, source/destination branches, author, reviewers, participants (with approval state), merge commit, comment and task counts.',
  annotations: READ,
  properties: { ...repoProps, pull_number: prNumber },
  required: ['repo', 'pull_number'],
  handler: async (a, ctx, workspace) => slim(await bitbucket(ctx, prPath(workspace, a))),
});

export const createPull = defineTool({
  description:
    'Open a pull request (POST .../pullrequests). `head` = source branch, `base` = destination branch (default: the repository main branch, applied by Bitbucket). Reviewers are account UUIDs ("{...}"), not usernames. The PR is visible to the whole team and notifies reviewers immediately.',
  annotations: WRITE,
  properties: {
    ...repoProps,
    title: { type: 'string', description: 'Pull request title' },
    head: { type: 'string', description: 'Source branch name' },
    base: { type: 'string', description: 'Destination branch name (default: repository main branch)' },
    body: { type: 'string', description: 'Description (Markdown). Bitbucket accepts up to ~32k characters.' },
    draft: { type: 'boolean', description: 'Open as a draft' },
    close_source_branch: { type: 'boolean', description: 'Delete the source branch when the PR is merged' },
    reviewers: { type: 'array', items: { type: 'string' }, description: 'Reviewer account UUIDs, e.g. "{1a2b...}"' },
  },
  required: ['repo', 'title', 'head'],
  handler: async (a, ctx, workspace) => {
    const base = strArg(a, 'base');
    const reviewers = strListArg(a, 'reviewers');
    return slim(
      await bitbucket(ctx, `${repoPath(workspace, strArg(a, 'repo', true))}/pullrequests`, {
        method: 'POST',
        body: {
          title: strArg(a, 'title', true),
          description: strArg(a, 'body'),
          source: { branch: { name: strArg(a, 'head', true) } },
          destination: base ? { branch: { name: base } } : undefined,
          draft: boolArg(a, 'draft'),
          close_source_branch: boolArg(a, 'close_source_branch'),
          reviewers: reviewers?.map((uuid) => ({ uuid })),
        },
      }),
    );
  },
});

const MERGE_STRATEGIES = ['merge_commit', 'squash', 'fast_forward', 'squash_fast_forward', 'rebase_fast_forward', 'rebase_merge'];

export const mergePull = defineTool({
  description:
    'MERGE a pull request (POST .../pullrequests/{id}/merge). THIS CHANGES THE DESTINATION BRANCH IMMEDIATELY and cannot be undone from here (a revert is a new commit); it can trigger branch-based Pipelines/deploys. If the destination branch has a merge queue Bitbucket queues the PR instead (HTTP 202, result has queued=true and a polling location). `merge_strategy` is Bitbucket\'s native set (GitHub\'s merge/squash/rebase map to merge_commit/squash/rebase_fast_forward).',
  annotations: WRITE_ASK,
  properties: {
    ...repoProps,
    pull_number: prNumber,
    merge_strategy: { type: 'string', enum: MERGE_STRATEGIES, description: 'Merge strategy (default: merge_commit, or the queue default). The repository may only allow some strategies.' },
    message: { type: 'string', description: 'Merge commit message (max 128 KiB)' },
    close_source_branch: { type: 'boolean', description: 'Delete the source branch after merging (default: as set on the PR)' },
  },
  required: ['repo', 'pull_number'],
  handler: async (a, ctx, workspace) => {
    const strategy = strArg(a, 'merge_strategy');
    if (strategy && !MERGE_STRATEGIES.includes(strategy)) throw new Error(`merge_strategy must be one of ${MERGE_STRATEGIES.join(', ')}.`);
    const res = await bitbucketRequest(ctx, `${prPath(workspace, a)}/merge`, {
      method: 'POST',
      params: { async: false },
      body: { merge_strategy: strategy, message: strArg(a, 'message'), close_source_branch: boolArg(a, 'close_source_branch') },
    });
    if (res.status === 202) return { queued: true, status: 202, location: res.location, note: 'Added to the merge queue; poll the location until the task completes.' };
    return slim(res.data);
  },
});

export const listPrFiles = defineTool({
  description: 'List the files changed by a pull request (GET .../pullrequests/{id}/diffstat): per file status, old/new path, lines_added, lines_removed. No patch text (use compare-commits with patch=true for a diff).',
  annotations: READ,
  properties: { ...repoProps, pull_number: prNumber, ...PAGE_PARAMS },
  required: ['repo', 'pull_number'],
  handler: async (a, ctx, workspace) => bitbucketPage(ctx, `${prPath(workspace, a)}/diffstat`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }),
});

export const listPrCommits = defineTool({
  description: 'List the commits of a pull request (GET .../pullrequests/{id}/commits).',
  annotations: READ,
  properties: { ...repoProps, pull_number: prNumber, ...PAGE_PARAMS },
  required: ['repo', 'pull_number'],
  handler: async (a, ctx, workspace) => bitbucketPage(ctx, `${prPath(workspace, a)}/commits`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }),
});

export const listPrReviewComments = defineTool({
  description: 'List the comments of a pull request (GET .../pullrequests/{id}/comments): general comments, inline comments (with inline.path / inline.to) and replies (parent.id). Bitbucket has no separate "review comment" collection.',
  annotations: READ,
  properties: { ...repoProps, pull_number: prNumber, ...PAGE_PARAMS },
  required: ['repo', 'pull_number'],
  handler: async (a, ctx, workspace) => bitbucketPage(ctx, `${prPath(workspace, a)}/comments`, { page: intArg(a, 'page'), pagelen: intArg(a, 'pagelen') }),
});

export const requestReviewers = defineTool({
  description:
    'Add reviewers to a pull request. Bitbucket has no "request reviewers" endpoint: this reads the PR, then PUTs it back with the existing reviewers PLUS the new account UUIDs (existing reviewers are kept, duplicates ignored). Reviewers are notified. Teams are not supported by Bitbucket. Returns the updated pull request.',
  annotations: WRITE,
  properties: {
    ...repoProps,
    pull_number: prNumber,
    reviewers: { type: 'array', items: { type: 'string' }, description: 'Reviewer account UUIDs, e.g. "{1a2b...}"' },
  },
  required: ['repo', 'pull_number', 'reviewers'],
  handler: async (a, ctx, workspace) => {
    const add = strListArg(a, 'reviewers', true);
    const path = prPath(workspace, a);
    const pr = (await bitbucket(ctx, path)) as {
      title: string;
      description?: string;
      state?: string;
      close_source_branch?: boolean;
      destination?: { branch?: { name?: string } };
      reviewers?: Array<{ uuid: string }>;
    };
    if (pr.state && pr.state !== 'OPEN') throw new Error(`Only OPEN pull requests can be changed (this one is ${pr.state}).`);
    const uuids = [...new Set([...(pr.reviewers ?? []).map((r) => r.uuid), ...add])];
    return slim(
      await bitbucket(ctx, path, {
        method: 'PUT',
        // PUT replaces the document: send back the fields we are not changing.
        body: {
          title: pr.title,
          description: pr.description,
          close_source_branch: pr.close_source_branch,
          destination: pr.destination?.branch?.name ? { branch: { name: pr.destination.branch.name } } : undefined,
          reviewers: uuids.map((uuid) => ({ uuid })),
        },
      }),
    );
  },
});

interface InlineComment {
  path: string;
  line?: number;
  body: string;
}

export const createPrReview = defineTool({
  description:
    'Review a pull request. `event` APPROVE → POST .../approve; REQUEST_CHANGES → POST .../request-changes (Bitbucket\'s own "needs work" state, distinct from a comment); COMMENT → a general comment. `body` is posted as a comment first (required for REQUEST_CHANGES and COMMENT); `comments` are inline comments on files. Several calls are made and they are not atomic: if the verdict fails after the comments went through, the error says which comments were already posted. Bitbucket has no review object: the result is {verdict, comments[]}.',
  annotations: WRITE,
  properties: {
    ...repoProps,
    pull_number: prNumber,
    event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'], description: 'Verdict of the review' },
    body: { type: 'string', description: 'Review comment (Markdown). Required for REQUEST_CHANGES and COMMENT.' },
    comments: {
      type: 'array',
      description: 'Inline comments. Each item: {path, line, body}; without `line` the comment is attached to the file.',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path relative to the repository root' },
          line: { type: 'number', description: 'Line in the NEW version of the file (1-based)' },
          body: { type: 'string', description: 'Comment body (Markdown)' },
        },
        required: ['path', 'body'],
      },
    },
  },
  required: ['repo', 'pull_number', 'event'],
  handler: async (a, ctx, workspace) => {
    const event = strArg(a, 'event', true);
    if (!['APPROVE', 'REQUEST_CHANGES', 'COMMENT'].includes(event)) throw new Error('event must be APPROVE, REQUEST_CHANGES or COMMENT.');
    const body = strArg(a, 'body');
    if ((event === 'REQUEST_CHANGES' || event === 'COMMENT') && (!body || body.trim() === '')) {
      throw new Error(`body is required when event is ${event}.`);
    }
    const raw = a.comments;
    if (raw !== undefined && !Array.isArray(raw)) throw new Error('comments must be an array.');
    const inline: InlineComment[] = (raw ?? []).map((c, i) => {
      const o = objArg({ c }, 'c', true);
      const line = o.line === undefined ? undefined : intArg({ line: o.line }, 'line');
      if (typeof o.path !== 'string' || !o.path || typeof o.body !== 'string' || !o.body) throw new Error(`comments[${i}] needs a non-empty path and body.`);
      return { path: o.path, line, body: o.body };
    });
    if (event === 'COMMENT' && !body && inline.length === 0) throw new Error('COMMENT needs a body or inline comments.');

    const path = prPath(workspace, a);
    const posted: unknown[] = [];
    const post = async (content: string, inlineSpec?: Record<string, unknown>) => {
      const c = await bitbucket(ctx, `${path}/comments`, { method: 'POST', body: { content: { raw: content }, inline: inlineSpec } });
      posted.push(slim(c));
    };
    if (body) await post(body);
    for (const c of inline) await post(c.body, { path: c.path, to: c.line });

    const endpoint = event === 'APPROVE' ? 'approve' : event === 'REQUEST_CHANGES' ? 'request-changes' : undefined;
    let verdict: unknown = null;
    if (endpoint) {
      try {
        verdict = slim(await bitbucket(ctx, `${path}/${endpoint}`, { method: 'POST' }));
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const ids = posted.map((p) => (p as { id?: number }).id).filter((x) => x !== undefined);
        throw Object.assign(new Error(`${msg}${ids.length ? ` (comments already posted before the verdict failed: ids ${ids.join(', ')})` : ''}`), { cause: error });
      }
    }
    return { verdict: event, verdict_response: verdict, comments: posted };
  },
});
