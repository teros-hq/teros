import { intArg, splitwiseRequest, strArg } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

export const getCurrentUser: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'Get the authenticated Splitwise user (GET /get_current_user): id, name, email, default currency, locale, notification settings. Call this first to learn your own user id (needed to build expense shares).',
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => splitwiseRequest(context, '/get_current_user'),
};

export const getUser: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'Get information about another Splitwise user by id (GET /get_user/{id}). Only users you share a group or friendship with are visible (403 otherwise).',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Splitwise user id' } },
    required: ['id'],
  },
  handler: async (args, context) => {
    const id = intArg(args, 'id', true);
    return splitwiseRequest(context, `/get_user/${id}`);
  },
};

export const updateUser: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, alwaysAsk: true } as ToolConfig['annotations'],
  description:
    'Update a Splitwise user profile (POST /update_user/{id}). Only send the fields that change. Normally you can only update yourself (use the id from get-current-user). WARNING: `password` changes the account password — only set it when the user explicitly asks. Splitwise can answer HTTP 200 while rejecting the change; failures are raised as errors.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'number', description: 'User id to update (your own id from get-current-user)' },
      first_name: { type: 'string', description: 'New first name' },
      last_name: { type: 'string', description: 'New last name' },
      email: { type: 'string', description: 'New email address' },
      password: { type: 'string', description: 'New password. Sensitive — only when explicitly requested.' },
      locale: { type: 'string', description: 'Locale code, e.g. "en"' },
      default_currency: { type: 'string', description: 'Default currency code (see get-currencies), e.g. "EUR"' },
    },
    required: ['id'],
  },
  handler: async (args, context) => {
    const id = intArg(args, 'id', true);
    const body: Record<string, unknown> = {};
    for (const key of ['first_name', 'last_name', 'email', 'password', 'locale', 'default_currency']) {
      const v = strArg(args, key);
      if (v !== undefined) body[key] = v;
    }
    if (Object.keys(body).length === 0) throw new Error('Provide at least one field to update.');
    return splitwiseRequest(context, `/update_user/${id}`, { method: 'POST', body });
  },
};
