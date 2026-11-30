import { ConfluenceApiError, boolArg, confluence, intArg, strArg } from '../lib/index.js';
import { READ, cursor, defineTool, limit } from './_define.js';

export const CQL_HELP =
  'CQL (Confluence Query Language) is NOT SQL and NOT Jira JQL. A query is `field operator value [AND|OR field operator value] [ORDER BY field [asc|desc]]`. ' +
  'Valid examples: `type = page AND space = ENG AND title ~ "runbook"` · `text ~ "incident review" AND lastmodified >= "2026-01-01" ORDER BY lastmodified DESC` · `label = "postmortem" AND type = blogpost` · `ancestor = 123456 AND type = page` · `creator = currentUser() AND type = page`. ' +
  'Fields: type (page, blogpost, comment, attachment), space (the space KEY), title, text (full text), label, ancestor / parent (page id), creator / contributor (accountId or currentUser()), created, lastmodified (dates as "yyyy-MM-dd"), id. ' +
  'Operators: = != ~ !~ (contains, for title/text) > >= < <= IN NOT IN. Quote values with spaces or dashes (`space = "MY-SPACE"`); `~` is for text matching, `=` for exact values. ' +
  'Pitfalls: ORDER BY only at the end; `space` takes the KEY (ENG), not the numeric id or the name; user fields (creator, contributor) take accountIds — user NAMES and emails do not work; dates need a quoted ISO date or relative (`now("-7d")`). ' +
  'Confluence\'s own parser error is returned verbatim when the query is invalid (e.g. `Could not parse cql : …`) — fix the query from that text; this app never rewrites a query.';

export const searchContent = defineTool({
  annotations: READ,
  description:
    'Search Confluence with CQL (GET /wiki/rest/api/search?cql= — **v1**: Confluence REST v2 has no search endpoint at all, so CQL always goes through v1). ' +
    CQL_HELP +
    ' Returns {results:[{content:{id,type,title,space…}, title, excerpt, url, lastModified, entityType}], start, limit, size, totalSize}. Result `content.id` feeds get-page / get-blogpost (v2). ' +
    'PAGINATION: when more results exist the response has `nextCursor` (from `_links.next`); pass it as `cursor` with the SAME cql for the next page. Results are filtered by the caller\'s permissions, and the search index lags a few seconds behind writes (a page you just created may not appear yet). The v1 search no longer supports user-specific CQL fields (user, user.fullname…) — use search-users for people.',
  properties: {
    cql: { type: 'string', description: 'CQL query, e.g. type = page AND space = ENG AND text ~ "onboarding"' },
    limit: { ...limit, description: 'Max results per page (default 25; Confluence caps it, 100 for content with expansions)' },
    cursor,
    excerpt: { type: 'string', enum: ['highlight', 'indexed', 'none', 'highlight_unescaped', 'indexed_unescaped'], description: 'Excerpt style (default highlight)' },
    includeArchivedSpaces: { type: 'boolean', description: 'Also search archived spaces' },
    expand: { type: 'array', items: { type: 'string' }, description: 'v1 expansions of each result, e.g. ["content.space","content.version"]' },
  },
  required: ['cql'],
  handler: async (args, context, site) => {
    const cql = strArg(args, 'cql', true);
    try {
      return await confluence(context, '/search', {
        api: 'v1',
        site,
        params: {
          cql,
          limit: intArg(args, 'limit'),
          cursor: strArg(args, 'cursor'),
          excerpt: strArg(args, 'excerpt'),
          includeArchivedSpaces: boolArg(args, 'includeArchivedSpaces'),
          expand: Array.isArray(args.expand) && args.expand.length > 0 ? (args.expand as unknown[]).map(String).join(',') : undefined,
        },
      });
    } catch (error) {
      // Not swallowed: the original message (Atlassian's parser error) is kept and a CQL reminder is appended.
      if (error instanceof ConfluenceApiError && error.status === 400) {
        throw new Error(`${error.message}\nYour CQL was: ${cql}\nReminder — ${CQL_HELP}`);
      }
      throw error;
    }
  },
});
