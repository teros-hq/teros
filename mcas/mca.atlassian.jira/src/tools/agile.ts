/**
 * Jira Software (Agile) tools. IMPORTANT: a DIFFERENT API namespace on the SAME
 * gateway host — /rest/agile/1.0 (boards, sprints, moves) and /rest/software/1.0
 * (token-paginated issue lists that replace the deprecated agile issue lists).
 * Both go through the same cloudId URL builder as REST v3.
 */

import { boolArg, csv, intArg, intListArg, jira, strArg, strListArg } from '../lib/index.js';
import { DELETE, READ, WRITE, WRITE_IDEMPOTENT, defineTool, maxResults, startAt } from './_define.js';

const NS =
  'This is the Jira SOFTWARE (Agile) API — a different namespace (/rest/agile/1.0) from the REST v3 issue API, reached on the same Atlassian gateway host. Only works on Jira Software projects; boards/sprints do not exist for pure Jira Work Management / Service projects.';
const NS_SW =
  'Uses /rest/software/1.0, the token-paginated successor of the deprecated /rest/agile/1.0 issue lists (same gateway host, still the Jira Software namespace, not REST v3).';

const boardId = { type: 'number', description: 'Board id (from list-boards)' };
const sprintId = { type: 'number', description: 'Sprint id (from list-sprints)' };

const issueListProps = {
  nextPageToken: { type: 'string', description: 'Token from the previous response to fetch the next page' },
  maxResults: { type: 'number', description: 'Page size' },
  jql: { type: 'string', description: 'Extra JQL filter applied on top of the scope, e.g. assignee = currentUser()' },
  validateQuery: { type: 'boolean', description: 'Fail on invalid JQL (default true)' },
  fields: { type: 'array', items: { type: 'string' }, description: 'Fields to return, e.g. ["summary","status","assignee","sprint"]' },
  expand: { type: 'string', description: 'Expansions, e.g. "names,schema"' },
  reconcileIssues: { type: 'array', items: { type: 'number' }, description: 'Issue ids to reconcile for read-after-write consistency' },
};

function issueListParams(args: Record<string, unknown>) {
  return {
    nextPageToken: strArg(args, 'nextPageToken'),
    maxResults: intArg(args, 'maxResults'),
    jql: strArg(args, 'jql'),
    validateQuery: boolArg(args, 'validateQuery'),
    fields: csv(strListArg(args, 'fields')),
    expand: strArg(args, 'expand'),
    reconcileIssues: intListArg(args, 'reconcileIssues'),
  };
}

export const listBoards = defineTool({
  annotations: READ,
  description:
    `List Jira Software boards (GET /rest/agile/1.0/board). ${NS} Offset-paginated ({values, startAt, maxResults, isLast}). Filter by type (scrum, kanban, simple), name, or projectKeyOrId.`,
  properties: {
    type: { type: 'string', description: 'scrum, kanban or simple (comma-separated allowed)' },
    name: { type: 'string', description: 'Board-name fragment' },
    projectKeyOrId: { type: 'string', description: 'Only boards that include this project' },
    orderBy: { type: 'string', enum: ['name', '-name', '+name'], description: 'Sort order' },
    startAt,
    maxResults,
  },
  handler: async (args, context, site) =>
    jira(context, '/board', {
      api: 'agile',
      site,
      params: {
        type: strArg(args, 'type'),
        name: strArg(args, 'name'),
        projectKeyOrId: strArg(args, 'projectKeyOrId'),
        orderBy: strArg(args, 'orderBy'),
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
      },
    }),
});

export const getBoard = defineTool({
  annotations: READ,
  description: `Get one board (GET /rest/agile/1.0/board/{boardId}): name, type, location (project). ${NS}`,
  properties: { boardId },
  required: ['boardId'],
  handler: async (args, context, site) => jira(context, `/board/${intArg(args, 'boardId', true)}`, { api: 'agile', site }),
});

export const getBoardConfiguration = defineTool({
  annotations: READ,
  description: `Board configuration (GET /rest/agile/1.0/board/{boardId}/configuration): columns with their statuses, the board filter, estimation field and ranking field. ${NS}`,
  properties: { boardId },
  required: ['boardId'],
  handler: async (args, context, site) => jira(context, `/board/${intArg(args, 'boardId', true)}/configuration`, { api: 'agile', site }),
});

export const listSprints = defineTool({
  annotations: READ,
  description: `List the sprints of a board (GET /rest/agile/1.0/board/{boardId}/sprint). ${NS} Offset-paginated. Boards that do not support sprints (kanban) answer 400. Filter by state: future, active, closed (comma-separated).`,
  properties: {
    boardId,
    state: { type: 'string', description: 'future, active, closed (comma-separated), e.g. "active,future"' },
    startAt,
    maxResults,
  },
  required: ['boardId'],
  handler: async (args, context, site) =>
    jira(context, `/board/${intArg(args, 'boardId', true)}/sprint`, {
      api: 'agile',
      site,
      params: { state: strArg(args, 'state'), startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    }),
});

export const getSprint = defineTool({
  annotations: READ,
  description: `Get one sprint (GET /rest/agile/1.0/sprint/{sprintId}): name, state (future/active/closed), dates, goal, originBoardId. ${NS}`,
  properties: { sprintId },
  required: ['sprintId'],
  handler: async (args, context, site) => jira(context, `/sprint/${intArg(args, 'sprintId', true)}`, { api: 'agile', site }),
});

const sprintDates = {
  startDate: { type: 'string', description: 'ISO 8601 date-time, e.g. "2026-11-23T09:00:00.000+01:00"' },
  endDate: { type: 'string', description: 'ISO 8601 date-time' },
  goal: { type: 'string', description: 'Sprint goal' },
};

export const createSprint = defineTool({
  annotations: WRITE,
  description: `Create a sprint in state "future" (POST /rest/agile/1.0/sprint). ${NS} \`originBoardId\` is the board that owns it. Start it later with start-sprint.`,
  properties: { name: { type: 'string', description: 'Sprint name' }, originBoardId: { type: 'number', description: 'Board id (scrum board)' }, ...sprintDates },
  required: ['name', 'originBoardId'],
  handler: async (args, context, site) =>
    jira(context, '/sprint', {
      api: 'agile',
      method: 'POST',
      site,
      body: {
        name: strArg(args, 'name', true),
        originBoardId: intArg(args, 'originBoardId', true),
        startDate: strArg(args, 'startDate'),
        endDate: strArg(args, 'endDate'),
        goal: strArg(args, 'goal'),
      },
    }),
});

export const updateSprint = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description: `Partially update a sprint (POST /rest/agile/1.0/sprint/{sprintId} — fields not sent are left unchanged). ${NS} Changes name, goal, startDate, endDate; it does NOT change the state — use start-sprint / close-sprint. A closed sprint only accepts name and goal changes.`,
  properties: { sprintId, name: { type: 'string', description: 'New name' }, ...sprintDates },
  required: ['sprintId'],
  handler: async (args, context, site) => {
    const body: Record<string, unknown> = {};
    for (const k of ['name', 'startDate', 'endDate', 'goal'] as const) {
      const v = strArg(args, k);
      if (v !== undefined) body[k] = v;
    }
    if (Object.keys(body).length === 0) throw new Error('Nothing to update: provide name, goal, startDate or endDate.');
    return jira(context, `/sprint/${intArg(args, 'sprintId', true)}`, { api: 'agile', method: 'POST', site, body });
  },
});

export const startSprint = defineTool({
  annotations: WRITE,
  description: `Start a sprint: state future → active (POST /rest/agile/1.0/sprint/{sprintId}). ${NS} The sprint must be in state "future" and needs both startDate and endDate (pass them here). Only one sprint per board can be active.`,
  properties: { sprintId, startDate: sprintDates.startDate, endDate: sprintDates.endDate },
  required: ['sprintId', 'startDate', 'endDate'],
  handler: async (args, context, site) =>
    jira(context, `/sprint/${intArg(args, 'sprintId', true)}`, {
      api: 'agile',
      method: 'POST',
      site,
      body: { state: 'active', startDate: strArg(args, 'startDate', true), endDate: strArg(args, 'endDate', true) },
    }),
});

export const closeSprint = defineTool({
  annotations: { ...WRITE_IDEMPOTENT, destructiveHint: true, irreversible: true },
  description: `Complete a sprint: state active → closed (POST /rest/agile/1.0/sprint/{sprintId}). ${NS} IRREVERSIBLE: a closed sprint cannot be reopened and only its name/goal stay editable; completeDate is set to now. The REST call takes no destination for unfinished issues — move them first with move-issues-to-sprint or move-issues-to-backlog if you do not want them to stay in the closed sprint.`,
  properties: { sprintId },
  required: ['sprintId'],
  handler: async (args, context, site) =>
    jira(context, `/sprint/${intArg(args, 'sprintId', true)}`, { api: 'agile', method: 'POST', site, body: { state: 'closed' } }),
});

export const deleteSprint = defineTool({
  annotations: DELETE,
  description: `Delete a sprint (DELETE /rest/agile/1.0/sprint/{sprintId}). ${NS} IRREVERSIBLE. Jira may refuse (for example for an active sprint); its error is returned verbatim. Returns {success:true,status:204}.`,
  properties: { sprintId },
  required: ['sprintId'],
  handler: async (args, context, site) => jira(context, `/sprint/${intArg(args, 'sprintId', true)}`, { api: 'agile', method: 'DELETE', site }),
});

export const getSprintIssues = defineTool({
  annotations: READ,
  description: `Issues in a sprint, ordered by rank (GET /rest/software/1.0/sprint/{sprintId}/issue). ${NS} ${NS_SW} TOKEN pagination: pass the response's nextPageToken back; no total, no auto-loop. Pass \`fields\` to keep it small. Includes Software fields (sprint, epic, flagged).`,
  properties: { sprintId, ...issueListProps },
  required: ['sprintId'],
  handler: async (args, context, site) =>
    jira(context, `/sprint/${intArg(args, 'sprintId', true)}/issue`, { api: 'software', site, params: issueListParams(args) }),
});

export const getBoardIssues = defineTool({
  annotations: READ,
  description: `All issues on a board (GET /rest/software/1.0/board/{boardId}/issue): everything the board filter matches, ordered by rank. ${NS} ${NS_SW} TOKEN pagination (nextPageToken), no total, no auto-loop.`,
  properties: { boardId, ...issueListProps },
  required: ['boardId'],
  handler: async (args, context, site) =>
    jira(context, `/board/${intArg(args, 'boardId', true)}/issue`, { api: 'software', site, params: issueListParams(args) }),
});

export const getBacklogIssues = defineTool({
  annotations: READ,
  description: `Backlog issues of a board — not in an active/future sprint (GET /rest/software/1.0/board/{boardId}/backlog). ${NS} ${NS_SW} TOKEN pagination (nextPageToken), no total, no auto-loop.`,
  properties: { boardId, ...issueListProps },
  required: ['boardId'],
  handler: async (args, context, site) =>
    jira(context, `/board/${intArg(args, 'boardId', true)}/backlog`, { api: 'software', site, params: issueListParams(args) }),
});

export const moveIssuesToSprint = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description: `Move issues into a sprint (POST /rest/agile/1.0/sprint/{sprintId}/issue). ${NS} Up to 50 issues (keys or ids). Optionally rank them with rankBeforeIssue OR rankAfterIssue (an issue already in the sprint). Moving to a closed sprint is rejected by Jira. Returns {success:true,status:204}.`,
  properties: {
    sprintId,
    issues: { type: 'array', items: { type: 'string' }, description: 'Up to 50 issue keys or ids' },
    rankBeforeIssue: { type: 'string', description: 'Place the moved issues before this issue' },
    rankAfterIssue: { type: 'string', description: 'Place the moved issues after this issue' },
  },
  required: ['sprintId', 'issues'],
  handler: async (args, context, site) => {
    const issues = strListArg(args, 'issues', true);
    if (issues.length > 50) throw new Error(`issues has ${issues.length} entries; Jira accepts at most 50.`);
    const before = strArg(args, 'rankBeforeIssue');
    const after = strArg(args, 'rankAfterIssue');
    if (before && after) throw new Error('Provide rankBeforeIssue OR rankAfterIssue, not both.');
    return jira(context, `/sprint/${intArg(args, 'sprintId', true)}/issue`, {
      api: 'agile',
      method: 'POST',
      site,
      body: { issues, rankBeforeIssue: before, rankAfterIssue: after },
    });
  },
});

export const moveIssuesToBacklog = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description: `Move issues out of their sprint back to the backlog (POST /rest/agile/1.0/backlog/issue, or /rest/agile/1.0/backlog/{boardId}/issue when boardId is given — use it for issues that belong to several boards). ${NS} Up to 50 issues (keys or ids). Returns {success:true,status:204}.`,
  properties: {
    issues: { type: 'array', items: { type: 'string' }, description: 'Up to 50 issue keys or ids' },
    boardId: { type: 'number', description: 'Optional board id: moves to that board\'s backlog' },
  },
  required: ['issues'],
  handler: async (args, context, site) => {
    const issues = strListArg(args, 'issues', true);
    if (issues.length > 50) throw new Error(`issues has ${issues.length} entries; Jira accepts at most 50.`);
    const board = intArg(args, 'boardId');
    return jira(context, board === undefined ? '/backlog/issue' : `/backlog/${board}/issue`, {
      api: 'agile',
      method: 'POST',
      site,
      body: { issues },
    });
  },
});

