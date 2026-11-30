import { flattenPeople, intArg, splitwiseRequest, strArg } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

export const listFriends: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    "List the current user's friends (GET /get_friends) with balances. NOTE: the `groups` entries only contain the balances shared with that friend.",
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => splitwiseRequest(context, '/get_friends'),
};

export const getFriend: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'Get details about a friend by their user id (GET /get_friend/{id}).',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'User id of the friend' } },
    required: ['id'],
  },
  handler: async (args, context) => splitwiseRequest(context, `/get_friend/${intArg(args, 'id', true)}`),
};

export const createFriend: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  description:
    'Add a friend (POST /create_friend). If the other person is not on Splitwise yet, user_first_name is required; if they already exist, the name fields are ignored.',
  parameters: {
    type: 'object',
    properties: {
      user_email: { type: 'string', description: 'Email of the person to add' },
      user_first_name: { type: 'string', description: 'First name (required when the user does not exist yet)' },
      user_last_name: { type: 'string', description: 'Last name' },
    },
    required: ['user_email'],
  },
  handler: async (args, context) => {
    const body: Record<string, unknown> = { user_email: strArg(args, 'user_email', true) };
    const first = strArg(args, 'user_first_name');
    const last = strArg(args, 'user_last_name');
    if (first !== undefined) body.user_first_name = first;
    if (last !== undefined) body.user_last_name = last;
    return splitwiseRequest(context, '/create_friend', { method: 'POST', body });
  },
};

export const createFriends: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  description:
    'Add several friends at once (POST /create_friends). Each entry needs an email; first_name is required for people who are not on Splitwise yet. Entries are flattened internally to users__{index}__{property}.',
  parameters: {
    type: 'object',
    properties: {
      users: {
        type: 'array',
        description: 'People to add',
        items: {
          type: 'object',
          properties: {
            email: { type: 'string' },
            first_name: { type: 'string' },
            last_name: { type: 'string' },
          },
          required: ['email'],
        },
      },
    },
    required: ['users'],
  },
  handler: async (args, context) => {
    const body = flattenPeople(args.users, ['first_name', 'last_name', 'email'], (u) => !!u.email, 'must have an email.');
    return splitwiseRequest(context, '/create_friends', { method: 'POST', body });
  },
};

export const deleteFriend: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  description:
    'Break the friendship with a user (POST /delete_friend/{id}). Splitwise answers HTTP 200 even on failure; success=false is raised as an error here.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'User id of the friend' } },
    required: ['id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, `/delete_friend/${intArg(args, 'id', true)}`, { method: 'POST' }),
};
