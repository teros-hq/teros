#!/usr/bin/env bun

/**
 * Jira MCA v1.0.0
 *
 * Jira Cloud integration through the Atlassian OAuth 2.0 (3LO) gateway
 * (https://api.atlassian.com/ex/jira/{cloudId}/...): REST v3 + Jira Software
 * Agile API. Tokens come from the platform OAuth flow; the cloudId is resolved
 * from accessible-resources on every call (cached).
 *
 * Modules: issues, search, projects, users & groups, agile (boards/sprints),
 * reference data (comments, attachments, links, fields…), permissions.
 */

import { McaServer } from '@teros/mca-sdk';
import {
  healthCheck,
  createIssue,
  getIssue,
  updateIssue,
  deleteIssue,
  bulkCreateIssues,
  bulkFetchIssues,
  assignIssue,
  getTransitions,
  doTransition,
  getEditMeta,
  getCreateMetaIssueTypes,
  getCreateMetaFields,
  getIssueChangelog,
  listWatchers,
  addWatcher,
  removeWatcher,
  listWorklogs,
  addWorklog,
  updateWorklog,
  deleteWorklog,
  searchIssues,
  countIssues,
  validateJql,
  listProjects,
  getProject,
  getProjectIssueTypes,
  getProjectStatuses,
  listProjectRoles,
  getProjectRole,
  listProjectVersions,
  getVersion,
  createVersion,
  updateVersion,
  deleteVersion,
  listProjectComponents,
  getComponent,
  createComponent,
  updateComponent,
  deleteComponent,
  getMyself,
  getUser,
  searchUsers,
  bulkGetUsers,
  findAssignableUsers,
  findGroups,
  bulkGetGroups,
  getGroupMembers,
  listBoards,
  getBoard,
  getBoardConfiguration,
  listSprints,
  getSprint,
  createSprint,
  updateSprint,
  startSprint,
  closeSprint,
  deleteSprint,
  getSprintIssues,
  getBoardIssues,
  getBacklogIssues,
  moveIssuesToSprint,
  moveIssuesToBacklog,
  listComments,
  getComment,
  addComment,
  updateComment,
  deleteComment,
  listAttachments,
  getAttachment,
  getAttachmentSettings,
  addAttachment,
  deleteAttachment,
  listIssueLinkTypes,
  listIssueLinks,
  linkIssues,
  getIssueLink,
  deleteIssueLink,
  listPriorities,
  listStatuses,
  listResolutions,
  listFields,
  getMyPermissions,
  listPermissionKeys,
  checkPermissions,
  getPermittedProjects,
} from './tools/index.js';

const server = new McaServer({
  id: 'mca.atlassian.jira',
  name: 'Jira',
  version: '1.0.0',
});

server.tool('-health-check', healthCheck);
server.tool('create-issue', createIssue);
server.tool('get-issue', getIssue);
server.tool('update-issue', updateIssue);
server.tool('delete-issue', deleteIssue);
server.tool('bulk-create-issues', bulkCreateIssues);
server.tool('bulk-fetch-issues', bulkFetchIssues);
server.tool('assign-issue', assignIssue);
server.tool('get-transitions', getTransitions);
server.tool('do-transition', doTransition);
server.tool('get-edit-meta', getEditMeta);
server.tool('get-create-meta-issue-types', getCreateMetaIssueTypes);
server.tool('get-create-meta-fields', getCreateMetaFields);
server.tool('get-issue-changelog', getIssueChangelog);
server.tool('list-watchers', listWatchers);
server.tool('add-watcher', addWatcher);
server.tool('remove-watcher', removeWatcher);
server.tool('list-worklogs', listWorklogs);
server.tool('add-worklog', addWorklog);
server.tool('update-worklog', updateWorklog);
server.tool('delete-worklog', deleteWorklog);
server.tool('search-issues', searchIssues);
server.tool('count-issues', countIssues);
server.tool('validate-jql', validateJql);
server.tool('list-projects', listProjects);
server.tool('get-project', getProject);
server.tool('get-project-issue-types', getProjectIssueTypes);
server.tool('get-project-statuses', getProjectStatuses);
server.tool('list-project-roles', listProjectRoles);
server.tool('get-project-role', getProjectRole);
server.tool('list-project-versions', listProjectVersions);
server.tool('get-version', getVersion);
server.tool('create-version', createVersion);
server.tool('update-version', updateVersion);
server.tool('delete-version', deleteVersion);
server.tool('list-project-components', listProjectComponents);
server.tool('get-component', getComponent);
server.tool('create-component', createComponent);
server.tool('update-component', updateComponent);
server.tool('delete-component', deleteComponent);
server.tool('get-myself', getMyself);
server.tool('get-user', getUser);
server.tool('search-users', searchUsers);
server.tool('bulk-get-users', bulkGetUsers);
server.tool('find-assignable-users', findAssignableUsers);
server.tool('find-groups', findGroups);
server.tool('bulk-get-groups', bulkGetGroups);
server.tool('get-group-members', getGroupMembers);
server.tool('list-boards', listBoards);
server.tool('get-board', getBoard);
server.tool('get-board-configuration', getBoardConfiguration);
server.tool('list-sprints', listSprints);
server.tool('get-sprint', getSprint);
server.tool('create-sprint', createSprint);
server.tool('update-sprint', updateSprint);
server.tool('start-sprint', startSprint);
server.tool('close-sprint', closeSprint);
server.tool('delete-sprint', deleteSprint);
server.tool('get-sprint-issues', getSprintIssues);
server.tool('get-board-issues', getBoardIssues);
server.tool('get-backlog-issues', getBacklogIssues);
server.tool('move-issues-to-sprint', moveIssuesToSprint);
server.tool('move-issues-to-backlog', moveIssuesToBacklog);
server.tool('list-comments', listComments);
server.tool('get-comment', getComment);
server.tool('add-comment', addComment);
server.tool('update-comment', updateComment);
server.tool('delete-comment', deleteComment);
server.tool('list-attachments', listAttachments);
server.tool('get-attachment', getAttachment);
server.tool('get-attachment-settings', getAttachmentSettings);
server.tool('add-attachment', addAttachment);
server.tool('delete-attachment', deleteAttachment);
server.tool('list-issue-link-types', listIssueLinkTypes);
server.tool('list-issue-links', listIssueLinks);
server.tool('link-issues', linkIssues);
server.tool('get-issue-link', getIssueLink);
server.tool('delete-issue-link', deleteIssueLink);
server.tool('list-priorities', listPriorities);
server.tool('list-statuses', listStatuses);
server.tool('list-resolutions', listResolutions);
server.tool('list-fields', listFields);
server.tool('get-my-permissions', getMyPermissions);
server.tool('list-permission-keys', listPermissionKeys);
server.tool('check-permissions', checkPermissions);
server.tool('get-permitted-projects', getPermittedProjects);

server
  .start()
  .then(() => {
    console.error('Jira MCA server running (v1.0.0 — REST v3 + Agile 1.0)');
  })
  .catch((error) => {
    console.error('Failed to start Jira MCA:', error);
    process.exit(1);
  });
