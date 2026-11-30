import { flattenPeople, intArg, splitwiseRequest, strArg } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

const GROUP_TYPES = ['home', 'trip', 'couple', 'other', 'apartment', 'house'];

export const listGroups: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    "List the current user's groups (GET /get_groups), with members and balances. NOTE: expenses that belong to no group are listed under a pseudo-group with id 0.",
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => splitwiseRequest(context, '/get_groups'),
};

export const getGroup: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'Get a group by id (GET /get_group/{id}): members, balances and simplified debts.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Group id' } },
    required: ['id'],
  },
  handler: async (args, context) => splitwiseRequest(context, `/get_group/${intArg(args, 'id', true)}`),
};

export const createGroup: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  description:
    'Create a group (POST /create_group). The current user is added automatically. Members go in `users`; each needs user_id OR email (first_name/last_name optional, used when the email is not yet a Splitwise user). Prefer group_type "home" over "house"/"apartment".',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Group name' },
      group_type: { type: 'string', enum: GROUP_TYPES, description: 'What the group is for. Prefer "home" over "house"/"apartment".' },
      simplify_by_default: { type: 'boolean', description: 'Turn on "simplify debts" for this group' },
      users: {
        type: 'array',
        description: 'Extra members. Flattened internally to users__{index}__{property}.',
        items: {
          type: 'object',
          properties: {
            user_id: { type: 'number' },
            email: { type: 'string' },
            first_name: { type: 'string' },
            last_name: { type: 'string' },
          },
        },
      },
    },
    required: ['name'],
  },
  handler: async (args, context) => {
    const body: Record<string, unknown> = { name: strArg(args, 'name', true) };
    const type = strArg(args, 'group_type');
    if (type !== undefined) {
      if (!GROUP_TYPES.includes(type)) throw new Error(`group_type must be one of: ${GROUP_TYPES.join(', ')}.`);
      body.group_type = type;
    }
    if (args.simplify_by_default !== undefined) body.simplify_by_default = Boolean(args.simplify_by_default);
    if (args.users !== undefined) {
      Object.assign(
        body,
        flattenPeople(
          args.users,
          ['user_id', 'first_name', 'last_name', 'email'],
          (u) => !!u.user_id || !!u.email,
          'must have user_id or email.',
        ),
      );
    }
    return splitwiseRequest(context, '/create_group', { method: 'POST', body });
  },
};

export const deleteGroup: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, alwaysAsk: true } as ToolConfig['annotations'],
  description:
    'Delete a group (POST /delete_group/{id}). DESTRUCTIVE: destroys all associated records (expenses, etc.). It can be undone with restore-group. Check the returned success flag — Splitwise may answer HTTP 200 for a failure (raised as an error here).',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Group id to delete' } },
    required: ['id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, `/delete_group/${intArg(args, 'id', true)}`, { method: 'POST' }),
};

export const restoreGroup: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description:
    'Restore a previously deleted group (POST /undelete_group/{id}). Splitwise answers HTTP 200 even on failure; success=false is raised as an error here.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Group id to restore' } },
    required: ['id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, `/undelete_group/${intArg(args, 'id', true)}`, { method: 'POST' }),
};

export const addUserToGroup: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  description:
    'Add a user to a group (POST /add_user_to_group). Identify the user EITHER by user_id, OR by first_name + last_name + email (all three required). Splitwise answers HTTP 200 even on failure; success=false is raised as an error here.',
  parameters: {
    type: 'object',
    properties: {
      group_id: { type: 'number', description: 'Group id' },
      user_id: { type: 'number', description: 'Existing user id (alternative to first_name/last_name/email)' },
      first_name: { type: 'string' },
      last_name: { type: 'string' },
      email: { type: 'string' },
    },
    required: ['group_id'],
  },
  handler: async (args, context) => {
    const group_id = intArg(args, 'group_id', true);
    const user_id = intArg(args, 'user_id');
    if (user_id !== undefined) {
      return splitwiseRequest(context, '/add_user_to_group', { method: 'POST', body: { group_id, user_id } });
    }
    const first_name = strArg(args, 'first_name');
    const last_name = strArg(args, 'last_name');
    const email = strArg(args, 'email');
    if (!first_name || !last_name || !email) {
      throw new Error('Provide user_id, or all of first_name, last_name and email.');
    }
    return splitwiseRequest(context, '/add_user_to_group', {
      method: 'POST',
      body: { group_id, first_name, last_name, email },
    });
  },
};

export const removeUserFromGroup: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
  description:
    'Remove a user from a group (POST /remove_user_from_group). Fails if the user has a non-zero balance in the group. Splitwise answers HTTP 200 even on failure; success=false is raised as an error here.',
  parameters: {
    type: 'object',
    properties: {
      group_id: { type: 'number', description: 'Group id' },
      user_id: { type: 'number', description: 'User id to remove' },
    },
    required: ['group_id', 'user_id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, '/remove_user_from_group', {
      method: 'POST',
      body: { group_id: intArg(args, 'group_id', true), user_id: intArg(args, 'user_id', true) },
    }),
};
