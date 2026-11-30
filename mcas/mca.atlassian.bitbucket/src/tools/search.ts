import { assertSlug, bitbucketRequest, strArg, intArg } from '../lib/index.js';
import { READ, defineTool } from './_define.js';

export const searchCode = defineTool({
  description:
    'Search code inside ONE workspace (POST /workspaces/{workspace}/codesearch — the successor of the deprecated GET /workspaces/{ws}/search/code). Lexical search on the default branch of every repository the account can read; narrow with repo / language / extension / path. Bitbucket has no cross-workspace code search. Paginated by cursor: pass back `request_id` and `next_cursor` from the previous result with the SAME query and filters. NOTE: Bitbucket rejects credentials that do not identify the user with 403 (see README: consumer-OAuth tokens may need the identity migration).',
  annotations: READ,
  properties: {
    query: { type: 'string', description: 'Search term (max 1024 characters)' },
    repo: { type: 'string', description: 'Restrict to this repository slug (supports "*" wildcard, e.g. "api-*")' },
    language: { type: 'string', description: 'Language name, e.g. "typescript"' },
    extension: { type: 'string', description: 'File extension without the dot, e.g. "ts"' },
    path: { type: 'string', description: 'Path wildcard, e.g. "src/*/index.ts" (case-sensitive, must match the whole path)' },
    max_results: { type: 'number', description: 'Results per page, 1-100 (default 50)' },
    request_id: { type: 'string', description: 'The `id` of the previous result (pagination only)' },
    next_cursor: { type: 'string', description: 'The `pagination.next_cursor` of the previous result (pagination only)' },
  },
  required: ['query'],
  handler: async (a, ctx, workspace) => {
    assertSlug(workspace, 'workspace');
    const term = strArg(a, 'query', true);
    if (term.length > 1024) throw new Error('query must be at most 1024 characters.');
    const filters: Array<Record<string, unknown>> = [];
    const repo = strArg(a, 'repo');
    const language = strArg(a, 'language');
    const extension = strArg(a, 'extension');
    const path = strArg(a, 'path');
    if (repo) filters.push(repo.includes('*') || repo.includes('?') ? { attribute: 'repository', wildcard: repo } : { attribute: 'repository', eq: repo });
    if (language) filters.push({ attribute: 'language', eq: language });
    if (extension) filters.push({ attribute: 'extension', eq: extension });
    if (path) filters.push({ attribute: 'path', wildcard: path });
    const max = intArg(a, 'max_results');
    if (max !== undefined && (max < 1 || max > 100)) throw new Error('max_results must be between 1 and 100.');
    const requestId = strArg(a, 'request_id');
    const cursor = strArg(a, 'next_cursor');
    if (Boolean(requestId) !== Boolean(cursor)) throw new Error('request_id and next_cursor must be passed together (pagination).');

    const body = {
      query: { search_term: term, filters: filters.length === 0 ? undefined : filters.length === 1 ? filters[0] : { and: filters } },
      config: max === undefined ? undefined : { max_results: max },
      request_id: requestId,
      pagination: cursor ? { next_cursor: cursor } : undefined,
    };
    const { data } = await bitbucketRequest(ctx, `/workspaces/${encodeURIComponent(workspace)}/codesearch`, { method: 'POST', body });
    return data;
  },
});
