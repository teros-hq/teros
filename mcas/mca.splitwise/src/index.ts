#!/usr/bin/env bun

/**
 * Splitwise MCA v1.0.0
 *
 * Splitwise API v3.0 integration (https://dev.splitwise.com/) using McaServer
 * with HTTP transport. The API key is fetched on demand from the backend.
 *
 * Splitwise's self-serve API is NOT for commercial / fee-based use (see README).
 *
 * Modules: users, groups, friends, expenses, comments, notifications,
 * currencies, categories.
 */

import { McaServer } from '@teros/mca-sdk';
import {
  healthCheck,
  getCurrentUser,
  getUser,
  updateUser,
  listGroups,
  getGroup,
  createGroup,
  deleteGroup,
  restoreGroup,
  addUserToGroup,
  removeUserFromGroup,
  listFriends,
  getFriend,
  createFriend,
  createFriends,
  deleteFriend,
  getExpense,
  listExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  restoreExpense,
  getComments,
  createComment,
  deleteComment,
  getNotifications,
  getCurrencies,
  getCategories,
} from './tools/index.js';

const server = new McaServer({
  id: 'mca.splitwise',
  name: 'Splitwise',
  version: '1.0.0',
});

server.tool('-health-check', healthCheck);
server.tool('get-current-user', getCurrentUser);
server.tool('get-user', getUser);
server.tool('update-user', updateUser);
server.tool('list-groups', listGroups);
server.tool('get-group', getGroup);
server.tool('create-group', createGroup);
server.tool('delete-group', deleteGroup);
server.tool('restore-group', restoreGroup);
server.tool('add-user-to-group', addUserToGroup);
server.tool('remove-user-from-group', removeUserFromGroup);
server.tool('list-friends', listFriends);
server.tool('get-friend', getFriend);
server.tool('create-friend', createFriend);
server.tool('create-friends', createFriends);
server.tool('delete-friend', deleteFriend);
server.tool('get-expense', getExpense);
server.tool('list-expenses', listExpenses);
server.tool('create-expense', createExpense);
server.tool('update-expense', updateExpense);
server.tool('delete-expense', deleteExpense);
server.tool('restore-expense', restoreExpense);
server.tool('get-comments', getComments);
server.tool('create-comment', createComment);
server.tool('delete-comment', deleteComment);
server.tool('get-notifications', getNotifications);
server.tool('get-currencies', getCurrencies);
server.tool('get-categories', getCategories);

server
  .start()
  .then(() => {
    console.error('Splitwise MCA server running (v1.0.0 — API v3.0)');
  })
  .catch((error) => {
    console.error('Failed to start Splitwise MCA:', error);
    process.exit(1);
  });
