import {
  boolArg,
  csv,
  intArg,
  jira,
  normalizeIssueFields,
  normalizeIssueUpdate,
  objArg,
  pathArg,
  strArg,
  strListArg,
  toAdf,
} from '../lib/index.js';
import { DELETE, READ, WRITE, WRITE_IDEMPOTENT, defineTool, expandList, fieldsList, issueIdOrKey, maxResults, richText, startAt } from './_define.js';

const FIELDS_VS_UPDATE =
  '`fields` REPLACES a field value; `update` applies operations (add/remove/set/edit) so list-like fields (labels, components, fixVersions, comment, issuelinks) can be appended to or trimmed without resending them. Do not put the same field in both.';

const CUSTOMFIELD_WARNING =
  'Never invent customfield_* ids or value shapes: read them from get-create-meta-fields (create) or get-edit-meta (edit) first, or list-fields.';

export const createIssue = defineTool({
  annotations: WRITE,
  description:
    `Create an issue (POST /rest/api/3/issue). \`fields\` must contain at least project ({"key":"PROJ"} or {"id":"10000"}), issuetype ({"id":"10001"} or {"name":"Task"}) and summary, plus whatever the project's create screen requires. ${CUSTOMFIELD_WARNING} ` +
    'description/environment: plain string (converted to ADF) or an ADF document object. Assignee/reporter use {"accountId":"..."} (get accountIds with search-users or find-assignable-users). Parent/epic link: {"parent":{"key":"PROJ-1"}}. ' +
    'Field-level validation errors come back verbatim as `errors` ({field: message}); fix those fields and retry. Creates a visible record and may notify people. Returns {id, key, self}.',
  properties: {
    fields: { type: 'object', description: 'Issue fields, e.g. {"project":{"key":"PROJ"},"issuetype":{"name":"Task"},"summary":"Fix login","description":"Steps...","labels":["backend"]}' },
    update: { type: 'object', description: 'Optional update operations on create, e.g. {"issuelinks":[{"add":{"type":{"name":"Blocks"},"outwardIssue":{"key":"PROJ-2"}}}]}' },
    updateHistory: { type: 'boolean', description: 'Add the issue to the user\'s "recently viewed" list' },
  },
  required: ['fields'],
  handler: async (args, context, site) => {
    const update = objArg(args, 'update');
    return jira(context, '/issue', {
      method: 'POST',
      site,
      params: { updateHistory: boolArg(args, 'updateHistory') },
      body: {
        fields: normalizeIssueFields(objArg(args, 'fields', true)),
        ...(update ? { update: normalizeIssueUpdate(update) } : {}),
      },
    });
  },
});

export const getIssue = defineTool({
  annotations: READ,
  description:
    'Get one issue (GET /rest/api/3/issue/{issueIdOrKey}). By default returns ALL navigable fields, which is large: pass `fields` (e.g. ["summary","status","assignee","labels"]). Rich-text fields (description, comments) come back as ADF documents. Use expand ["changelog"] for history inline, ["renderedFields"] for HTML. Custom fields appear as customfield_NNNNN — get their names with list-fields. Returns 404 when the issue does not exist OR you cannot see it.',
  properties: {
    issueIdOrKey,
    fields: fieldsList,
    expand: expandList('renderedFields, names, schema, transitions, editmeta, changelog, versionedRepresentations'),
    properties: { type: 'array', items: { type: 'string' }, description: 'Issue property keys to return' },
    fieldsByKeys: { type: 'boolean', description: 'Treat `fields` entries as field keys instead of ids' },
    updateHistory: { type: 'boolean', description: 'Add the issue to the "recently viewed" list' },
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}`, {
      site,
      params: {
        fields: csv(strListArg(args, 'fields')),
        expand: csv(strListArg(args, 'expand')),
        properties: csv(strListArg(args, 'properties')),
        fieldsByKeys: boolArg(args, 'fieldsByKeys'),
        updateHistory: boolArg(args, 'updateHistory'),
      },
    }),
});

export const updateIssue = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    `Edit an issue (PUT /rest/api/3/issue/{issueIdOrKey}). ${FIELDS_VS_UPDATE} Send ONLY what changes. ${CUSTOMFIELD_WARNING} ` +
    'description/environment/comment bodies: plain string (converted to ADF) or ADF object. To change status use do-transition, to change assignee prefer assign-issue. ' +
    'Field-level errors come back verbatim as `errors` ({field: message}). Jira answers 204 with no body: this tool returns {success:true,status:204} (or the issue when returnIssue=true).',
  properties: {
    issueIdOrKey,
    fields: { type: 'object', description: 'Fields to REPLACE, e.g. {"summary":"New title","labels":["a","b"]} (labels here replaces the whole list)' },
    update: { type: 'object', description: 'Operations per field, e.g. {"labels":[{"add":"urgent"},{"remove":"old"}],"comment":[{"add":{"body":"Done"}}]}' },
    notifyUsers: { type: 'boolean', description: 'Send notifications to watchers (default true)' },
    overrideScreenSecurity: { type: 'boolean', description: 'Skip screen security (admin only)' },
    overrideEditableFlag: { type: 'boolean', description: 'Skip the editable flag (admin only)' },
    returnIssue: { type: 'boolean', description: 'Return the updated issue instead of an empty confirmation' },
    expand: { type: 'string', description: 'Expansions for the returned issue (requires returnIssue)' },
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) => {
    const fields = objArg(args, 'fields');
    const update = objArg(args, 'update');
    if (!fields && !update) throw new Error('Provide `fields` and/or `update` — nothing to change otherwise.');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}`, {
      method: 'PUT',
      site,
      params: {
        notifyUsers: boolArg(args, 'notifyUsers'),
        overrideScreenSecurity: boolArg(args, 'overrideScreenSecurity'),
        overrideEditableFlag: boolArg(args, 'overrideEditableFlag'),
        returnIssue: boolArg(args, 'returnIssue'),
        expand: strArg(args, 'expand'),
      },
      body: {
        ...(fields ? { fields: normalizeIssueFields(fields) } : {}),
        ...(update ? { update: normalizeIssueUpdate(update) } : {}),
      },
    });
  },
});

export const deleteIssue = defineTool({
  annotations: DELETE,
  description:
    'Delete an issue (DELETE /rest/api/3/issue/{issueIdOrKey}). IRREVERSIBLE: the issue, its comments, worklogs and attachments are gone, there is no trash or restore. `deleteSubtasks` is REQUIRED and explicit: true deletes the subtasks too; false makes Jira refuse (400) when the issue has subtasks. Jira answers 204 with no body: returns {success:true,status:204}.',
  properties: {
    issueIdOrKey,
    deleteSubtasks: { type: 'boolean', description: 'REQUIRED. true = also delete subtasks; false = fail if the issue has subtasks' },
  },
  required: ['issueIdOrKey', 'deleteSubtasks'],
  handler: async (args, context, site) => {
    const del = boolArg(args, 'deleteSubtasks');
    if (del === undefined) throw new Error('deleteSubtasks is required (true or false) — it must be an explicit decision.');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}`, {
      method: 'DELETE',
      site,
      params: { deleteSubtasks: String(del) },
    });
  },
});

export const bulkCreateIssues = defineTool({
  annotations: WRITE,
  description:
    `Create up to 50 issues in one call (POST /rest/api/3/issue/bulk). Each entry has the same shape as create-issue: {fields:{...}, update?:{...}}. ${CUSTOMFIELD_WARNING} ` +
    'Partial success is possible: Jira returns {issues:[created...], errors:[{status, elementErrors:{errorMessages, errors}, failedElementNumber}...]}. The result is returned intact and a `warning` is added when `errors` is non-empty — check it before assuming all were created. Creates visible records.',
  properties: {
    issueUpdates: {
      type: 'array',
      items: { type: 'object' },
      description: 'Up to 50 entries: [{"fields":{"project":{"key":"PROJ"},"issuetype":{"name":"Task"},"summary":"One"}}, ...]',
    },
  },
  required: ['issueUpdates'],
  handler: async (args, context, site) => {
    const list = args.issueUpdates;
    if (!Array.isArray(list) || list.length === 0) throw new Error('issueUpdates must be a non-empty array.');
    if (list.length > 50) throw new Error(`issueUpdates has ${list.length} entries; Jira accepts at most 50 per call.`);
    const issueUpdates = list.map((entry, i) => {
      if (entry === null || typeof entry !== 'object') throw new Error(`issueUpdates[${i}] must be an object.`);
      const e = entry as Record<string, unknown>;
      const f = e.fields;
      if (f === null || typeof f !== 'object') throw new Error(`issueUpdates[${i}].fields is required (object).`);
      const u = e.update;
      return {
        ...e,
        fields: normalizeIssueFields(f as Record<string, unknown>),
        ...(u && typeof u === 'object' ? { update: normalizeIssueUpdate(u as Record<string, unknown>) } : {}),
      };
    });
    const result = (await jira(context, '/issue/bulk', { method: 'POST', site, body: { issueUpdates } })) as Record<string, unknown>;
    const errs = result.errors;
    if (Array.isArray(errs) && errs.length > 0) {
      return { ...result, warning: `${errs.length} of ${issueUpdates.length} issues were NOT created — see errors[].failedElementNumber / elementErrors.` };
    }
    return result;
  },
});

export const bulkFetchIssues = defineTool({
  annotations: READ,
  description:
    'Fetch up to 100 issues by id or key in one call (POST /rest/api/3/issue/bulkfetch). Returns {issues, issueErrors}: ids that could not be fetched are reported in issueErrors, not thrown. Pass `fields` to keep the payload small.',
  properties: {
    issueIdsOrKeys: { type: 'array', items: { type: 'string' }, description: 'Up to 100 issue ids or keys' },
    fields: fieldsList,
    expand: expandList('names, schema, changelog, renderedFields…'),
    properties: { type: 'array', items: { type: 'string' }, description: 'Issue property keys to return' },
    fieldsByKeys: { type: 'boolean', description: 'Treat `fields` entries as field keys instead of ids' },
  },
  required: ['issueIdsOrKeys'],
  handler: async (args, context, site) => {
    const ids = strListArg(args, 'issueIdsOrKeys', true);
    if (ids.length > 100) throw new Error(`issueIdsOrKeys has ${ids.length} entries; Jira accepts at most 100.`);
    return jira(context, '/issue/bulkfetch', {
      method: 'POST',
      site,
      body: {
        issueIdsOrKeys: ids,
        fields: strListArg(args, 'fields'),
        expand: strListArg(args, 'expand'),
        properties: strListArg(args, 'properties'),
        fieldsByKeys: boolArg(args, 'fieldsByKeys'),
      },
    });
  },
});

export const assignIssue = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    'Assign an issue (PUT /rest/api/3/issue/{issueIdOrKey}/assignee). Provide EXACTLY ONE of: `accountId` (a real accountId from search-users / find-assignable-users; "-1" = the project\'s default assignee) or `unassign: true`. Returns {success:true,status:204}. Fails (400) if the user is not assignable in that project — check with find-assignable-users first. Notifies the new assignee.',
  properties: {
    issueIdOrKey,
    accountId: { type: 'string', description: 'Atlassian accountId of the new assignee, or "-1" for the project default assignee' },
    unassign: { type: 'boolean', description: 'true = remove the assignee' },
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) => {
    const accountId = strArg(args, 'accountId');
    const unassign = boolArg(args, 'unassign') === true;
    if ((accountId === undefined) === !unassign) throw new Error('Provide exactly one of `accountId` or `unassign: true`.');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/assignee`, {
      method: 'PUT',
      site,
      body: { accountId: unassign ? null : accountId },
    });
  },
});

export const getTransitions = defineTool({
  annotations: READ,
  description:
    'List the transitions the current user can apply to an issue right now (GET /rest/api/3/issue/{issueIdOrKey}/transitions). Transition ids are WORKFLOW-SPECIFIC and differ per project/issue type/current status: always call this before do-transition and use the returned `id`, never a guessed id or a status name. Use expand "transitions.fields" to see fields a transition requires (e.g. resolution).',
  properties: {
    issueIdOrKey,
    expand: { type: 'string', description: 'e.g. "transitions.fields" to include the fields shown on each transition screen' },
    transitionId: { type: 'string', description: 'Return only this transition' },
    includeUnavailableTransitions: { type: 'boolean', description: 'Also list transitions whose conditions are currently not met' },
    sortByOpsBarAndStatus: { type: 'boolean', description: 'Sort like the Jira UI' },
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/transitions`, {
      site,
      params: {
        expand: strArg(args, 'expand'),
        transitionId: strArg(args, 'transitionId'),
        includeUnavailableTransitions: boolArg(args, 'includeUnavailableTransitions'),
        sortByOpsBarAndStatus: boolArg(args, 'sortByOpsBarAndStatus'),
      },
    }),
});

export const doTransition = defineTool({
  annotations: WRITE,
  description:
    'Move an issue through its workflow (POST /rest/api/3/issue/{issueIdOrKey}/transitions). `transitionId` MUST come from get-transitions for this same issue (numeric string) — transition ids are workflow-specific and a status NAME is rejected here. Required transition-screen fields (e.g. resolution for "Done") go in `fields`; a comment can go in `update.comment`. Returns {success:true,status:204}. A 400 means required fields are missing — the error lists them under `errors`.',
  properties: {
    issueIdOrKey,
    transitionId: { type: 'string', description: 'Numeric transition id from get-transitions (NOT a status name)' },
    fields: { type: 'object', description: 'Fields on the transition screen, e.g. {"resolution":{"name":"Done"}}' },
    update: { type: 'object', description: 'Operations, e.g. {"comment":[{"add":{"body":"Closing"}}]}' },
  },
  required: ['issueIdOrKey', 'transitionId'],
  handler: async (args, context, site) => {
    const id = strArg(args, 'transitionId', true);
    if (!/^\d+$/.test(id)) {
      throw new Error(
        `transitionId must be the numeric id returned by get-transitions (got ${JSON.stringify(id)}). Status names are not accepted — call get-transitions and use the id of the transition you want.`,
      );
    }
    const fields = objArg(args, 'fields');
    const update = objArg(args, 'update');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/transitions`, {
      method: 'POST',
      site,
      body: {
        transition: { id },
        ...(fields ? { fields: normalizeIssueFields(fields) } : {}),
        ...(update ? { update: normalizeIssueUpdate(update) } : {}),
      },
    });
  },
});

export const getEditMeta = defineTool({
  annotations: READ,
  description:
    'Field schemas for EDITING an issue (GET /rest/api/3/issue/{issueIdOrKey}/editmeta): for each editable field its name, required flag, schema type, allowedValues and supported operations. Use this before update-issue to learn real field ids (customfield_*) and value shapes instead of guessing.',
  properties: {
    issueIdOrKey,
    overrideScreenSecurity: { type: 'boolean', description: 'Skip screen security (admin only)' },
    overrideEditableFlag: { type: 'boolean', description: 'Skip the editable flag (admin only)' },
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/editmeta`, {
      site,
      params: {
        overrideScreenSecurity: boolArg(args, 'overrideScreenSecurity'),
        overrideEditableFlag: boolArg(args, 'overrideEditableFlag'),
      },
    }),
});

export const getCreateMetaIssueTypes = defineTool({
  annotations: READ,
  description:
    'Issue types you can create in a project (GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes). This is the v3 replacement of the deprecated GET /issue/createmeta: step 1 of 2 — pick an issue type id here, then call get-create-meta-fields for its field schema. Offset-paginated.',
  properties: {
    projectIdOrKey: { type: 'string', description: 'Project key or id' },
    startAt,
    maxResults,
  },
  required: ['projectIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/createmeta/${pathArg(args, 'projectIdOrKey')}/issuetypes`, {
      site,
      params: { startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    }),
});

export const getCreateMetaFields = defineTool({
  annotations: READ,
  description:
    'Field schemas for CREATING an issue of one type in one project (GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes/{issueTypeId}): per field id, name, required, schema, allowedValues, defaultValue. This is what stops invented customfield_* ids — call it before create-issue. Step 2 of 2 after get-create-meta-issue-types. Offset-paginated.',
  properties: {
    projectIdOrKey: { type: 'string', description: 'Project key or id' },
    issueTypeId: { type: 'string', description: 'Issue type id from get-create-meta-issue-types' },
    startAt,
    maxResults,
  },
  required: ['projectIdOrKey', 'issueTypeId'],
  handler: async (args, context, site) =>
    jira(context, `/issue/createmeta/${pathArg(args, 'projectIdOrKey')}/issuetypes/${pathArg(args, 'issueTypeId')}`, {
      site,
      params: { startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    }),
});

export const getIssueChangelog = defineTool({
  annotations: READ,
  description:
    'Change history of an issue (GET /rest/api/3/issue/{issueIdOrKey}/changelog), oldest first: who changed which field from what to what. Offset-paginated (startAt/maxResults).',
  properties: { issueIdOrKey, startAt, maxResults },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/changelog`, {
      site,
      params: { startAt: intArg(args, 'startAt'), maxResults: intArg(args, 'maxResults') },
    }),
});

// ---- watchers ---------------------------------------------------------------

export const listWatchers = defineTool({
  annotations: READ,
  description:
    'List who watches an issue (GET /rest/api/3/issue/{issueIdOrKey}/watchers): {watchCount, isWatching, watchers:[users]}. The watcher list is only visible with the "Manage watchers" permission (otherwise just the count/isWatching).',
  properties: { issueIdOrKey },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) => jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/watchers`, { site }),
});

export const addWatcher = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    'Add a watcher to an issue (POST /rest/api/3/issue/{issueIdOrKey}/watchers). Jira takes a BARE JSON STRING body (the accountId in quotes, not an object) — this tool builds it. Adding someone else needs the "Manage watchers" permission. Returns {success:true,status:204}.',
  properties: { issueIdOrKey, accountId: { type: 'string', description: 'accountId of the user to add as watcher' } },
  required: ['issueIdOrKey', 'accountId'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/watchers`, {
      method: 'POST',
      site,
      body: strArg(args, 'accountId', true),
    }),
});

export const removeWatcher = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description:
    'Remove a watcher from an issue (DELETE /rest/api/3/issue/{issueIdOrKey}/watchers). The user goes in the QUERY STRING (accountId), not in a body. Removing someone else needs the "Manage watchers" permission. Returns {success:true,status:204}.',
  properties: { issueIdOrKey, accountId: { type: 'string', description: 'accountId of the watcher to remove' } },
  required: ['issueIdOrKey', 'accountId'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/watchers`, {
      method: 'DELETE',
      site,
      params: { accountId: strArg(args, 'accountId', true) },
    }),
});

// ---- worklogs ---------------------------------------------------------------

const WORKLOG_TIME =
  'Time spent: `timeSpent` ("3h 20m", Jira duration syntax) OR `timeSpentSeconds` (integer).';
const adjustEstimate = {
  type: 'string',
  enum: ['new', 'leave', 'manual', 'auto'],
  description: 'How to adjust the remaining estimate: auto (default, reduce by time spent), new (needs newEstimate), leave, manual',
};

function worklogBody(args: Record<string, unknown>, requireTime: boolean): Record<string, unknown> {
  const timeSpent = strArg(args, 'timeSpent');
  const timeSpentSeconds = intArg(args, 'timeSpentSeconds');
  if (timeSpent !== undefined && timeSpentSeconds !== undefined) throw new Error('Provide timeSpent OR timeSpentSeconds, not both.');
  if (requireTime && timeSpent === undefined && timeSpentSeconds === undefined) {
    throw new Error('timeSpent (e.g. "2h 30m") or timeSpentSeconds is required.');
  }
  const body: Record<string, unknown> = {};
  if (timeSpent !== undefined) body.timeSpent = timeSpent;
  if (timeSpentSeconds !== undefined) body.timeSpentSeconds = timeSpentSeconds;
  const started = strArg(args, 'started');
  if (started !== undefined) body.started = started;
  if (args.comment !== undefined && args.comment !== null) body.comment = toAdf('comment', args.comment);
  const visibility = objArg(args, 'visibility');
  if (visibility) body.visibility = visibility;
  return body;
}

const worklogProps = {
  timeSpent: { type: 'string', description: 'Duration in Jira syntax, e.g. "1d 2h 30m"' },
  timeSpentSeconds: { type: 'number', description: 'Duration in seconds' },
  started: { type: 'string', description: 'Start time, format yyyy-MM-dd\'T\'HH:mm:ss.SSSZ, e.g. "2026-11-19T09:00:00.000+0000". Default: now.' },
  comment: richText('Worklog comment'),
  visibility: { type: 'object', description: 'Restrict visibility, e.g. {"type":"group","identifier":"<groupId>"} or {"type":"role","value":"Administrators"}' },
  notifyUsers: { type: 'boolean', description: 'Notify watchers (default true)' },
  adjustEstimate,
  newEstimate: { type: 'string', description: 'New remaining estimate (required when adjustEstimate = "new")' },
};

export const listWorklogs = defineTool({
  annotations: READ,
  description:
    'List the worklogs of an issue (GET /rest/api/3/issue/{issueIdOrKey}/worklog). Comments are ADF. Offset-paginated; startedAfter/startedBefore are epoch milliseconds. Requires time tracking to be enabled on the site.',
  properties: {
    issueIdOrKey,
    startAt,
    maxResults,
    startedAfter: { type: 'number', description: 'Only worklogs started after this time (epoch ms)' },
    startedBefore: { type: 'number', description: 'Only worklogs started before this time (epoch ms)' },
    expand: { type: 'string', description: '"properties" to include worklog properties' },
  },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/worklog`, {
      site,
      params: {
        startAt: intArg(args, 'startAt'),
        maxResults: intArg(args, 'maxResults'),
        startedAfter: intArg(args, 'startedAfter'),
        startedBefore: intArg(args, 'startedBefore'),
        expand: strArg(args, 'expand'),
      },
    }),
});

export const addWorklog = defineTool({
  annotations: WRITE,
  description: `Log work on an issue (POST /rest/api/3/issue/{issueIdOrKey}/worklog). ${WORKLOG_TIME} Comment: plain string (converted to ADF) or ADF object. Also reduces the remaining estimate unless adjustEstimate says otherwise. Not idempotent: calling twice logs the time twice. Returns the worklog (with its id for update-worklog / delete-worklog).`,
  properties: { issueIdOrKey, ...worklogProps },
  required: ['issueIdOrKey'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/worklog`, {
      method: 'POST',
      site,
      params: {
        notifyUsers: boolArg(args, 'notifyUsers'),
        adjustEstimate: strArg(args, 'adjustEstimate'),
        newEstimate: strArg(args, 'newEstimate'),
      },
      body: worklogBody(args, true),
    }),
});

export const updateWorklog = defineTool({
  annotations: WRITE_IDEMPOTENT,
  description: `Update a worklog (PUT /rest/api/3/issue/{issueIdOrKey}/worklog/{id}). Send only the fields that change. ${WORKLOG_TIME} Comment: plain string (converted to ADF) or ADF object. Returns the updated worklog.`,
  properties: { issueIdOrKey, id: { type: 'string', description: 'Worklog id from list-worklogs' }, ...worklogProps },
  required: ['issueIdOrKey', 'id'],
  handler: async (args, context, site) => {
    const body = worklogBody(args, false);
    if (Object.keys(body).length === 0) throw new Error('Nothing to update: provide timeSpent/timeSpentSeconds, started, comment or visibility.');
    return jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/worklog/${pathArg(args, 'id')}`, {
      method: 'PUT',
      site,
      params: {
        notifyUsers: boolArg(args, 'notifyUsers'),
        adjustEstimate: strArg(args, 'adjustEstimate'),
        newEstimate: strArg(args, 'newEstimate'),
      },
      body,
    });
  },
});

export const deleteWorklog = defineTool({
  annotations: DELETE,
  description:
    'Delete a worklog (DELETE /rest/api/3/issue/{issueIdOrKey}/worklog/{id}). IRREVERSIBLE: the logged time is removed (the remaining estimate is adjusted per adjustEstimate). Returns {success:true,status:204}.',
  properties: {
    issueIdOrKey,
    id: { type: 'string', description: 'Worklog id from list-worklogs' },
    notifyUsers: { type: 'boolean', description: 'Notify watchers (default true)' },
    adjustEstimate,
    newEstimate: { type: 'string', description: 'New remaining estimate (adjustEstimate = "new")' },
    increaseBy: { type: 'string', description: 'Amount to increase the remaining estimate by (adjustEstimate = "manual")' },
  },
  required: ['issueIdOrKey', 'id'],
  handler: async (args, context, site) =>
    jira(context, `/issue/${pathArg(args, 'issueIdOrKey')}/worklog/${pathArg(args, 'id')}`, {
      method: 'DELETE',
      site,
      params: {
        notifyUsers: boolArg(args, 'notifyUsers'),
        adjustEstimate: strArg(args, 'adjustEstimate'),
        newEstimate: strArg(args, 'newEstimate'),
        increaseBy: strArg(args, 'increaseBy'),
      },
    }),
});
