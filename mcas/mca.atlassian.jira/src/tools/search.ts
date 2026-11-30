import { boolArg, csv, intArg, jira, strArg, strListArg } from '../lib/index.js';
import { READ, defineTool, expandList, fieldsList } from './_define.js';

const JQL_EXAMPLES =
  'Valid examples: `project = PROJ AND status = "In Progress" ORDER BY updated DESC` · `assignee = currentUser() AND resolution = Unresolved AND updatedDate >= -7d ORDER BY priority DESC`. ' +
  'Quote values with spaces ("In Progress"), use ORDER BY only at the end, and prefer accountId / currentUser() over names. The search endpoint rejects UNBOUNDED queries (no restriction at all, e.g. an empty or ORDER BY-only JQL) — always add a project, assignee, date or similar restriction.';

export const searchIssues = defineTool({
  annotations: READ,
  description:
    'Search issues with JQL (POST /rest/api/3/search/jql — the current search endpoint; the old /search is removed). ' +
    JQL_EXAMPLES +
    ' Invalid JQL fails with Jira\'s own message verbatim (e.g. "Field \'foo\' does not exist or you do not have permission to view it."); use validate-jql to check a query without running it. ' +
    'PAGINATION IS TOKEN-BASED: the response has `issues`, `isLast` and (when more exist) `nextPageToken`; pass it back as `nextPageToken` with the SAME jql to get the next page. There is NO total and no startAt — this tool does not invent one and never loops by itself (use count-issues for an approximate count). ' +
    'By default only issue ids are returned: pass `fields` (e.g. ["summary","status","assignee"]) to get content.',
  properties: {
    jql: { type: 'string', description: 'JQL query, e.g. project = PROJ AND status = "In Progress" ORDER BY updated DESC' },
    nextPageToken: { type: 'string', description: 'Token from the previous response (same jql) to fetch the next page' },
    maxResults: { type: 'number', description: 'Page size (server default 50, capped by Jira)' },
    fields: fieldsList,
    expand: expandList('names, schema, changelog, renderedFields…'),
    properties: { type: 'array', items: { type: 'string' }, description: 'Issue property keys to return' },
    fieldsByKeys: { type: 'boolean', description: 'Treat `fields` entries as field keys instead of ids' },
    reconcileIssues: { type: 'array', items: { type: 'number' }, description: 'Issue ids to reconcile for read-after-write consistency (right after a create/update)' },
  },
  required: ['jql'],
  handler: async (args, context, site) =>
    jira(context, '/search/jql', {
      method: 'POST',
      site,
      body: {
        jql: strArg(args, 'jql', true),
        nextPageToken: strArg(args, 'nextPageToken'),
        maxResults: intArg(args, 'maxResults'),
        fields: strListArg(args, 'fields'),
        expand: csv(strListArg(args, 'expand')),
        properties: strListArg(args, 'properties'),
        fieldsByKeys: boolArg(args, 'fieldsByKeys'),
        reconcileIssues: Array.isArray(args.reconcileIssues) ? args.reconcileIssues.map(Number) : undefined,
      },
    }),
});

export const countIssues = defineTool({
  annotations: READ,
  description:
    'APPROXIMATE number of issues matching a JQL (POST /rest/api/3/search/approximate-count) → {count}. Jira documents it as approximate; do not present it as exact. ' + JQL_EXAMPLES,
  properties: { jql: { type: 'string', description: 'JQL to count, e.g. project = PROJ AND resolution = Unresolved' } },
  required: ['jql'],
  handler: async (args, context, site) =>
    jira(context, '/search/approximate-count', { method: 'POST', site, body: { jql: strArg(args, 'jql', true) } }),
});

export const validateJql = defineTool({
  annotations: READ,
  description:
    'Parse and validate one or more JQL queries WITHOUT running them (POST /rest/api/3/jql/parse). Returns per query either the parsed structure or `errors` with Jira\'s syntax messages verbatim. validation: "strict" (default, all errors), "warn", "none". ' +
    'Example valid query: `project = PROJ AND status = "In Progress" ORDER BY updated DESC`.',
  properties: {
    queries: { type: 'array', items: { type: 'string' }, description: 'JQL queries to validate' },
    validation: { type: 'string', enum: ['strict', 'warn', 'none'], description: 'Validation mode (default strict)' },
  },
  required: ['queries'],
  handler: async (args, context, site) =>
    jira(context, '/jql/parse', {
      method: 'POST',
      site,
      params: { validation: strArg(args, 'validation') ?? 'strict' },
      body: { queries: strListArg(args, 'queries', true) },
    }),
});
