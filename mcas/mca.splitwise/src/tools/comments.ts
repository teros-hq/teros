import { intArg, splitwiseRequest, strArg } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

export const getComments: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'Get the comments of an expense (GET /get_comments?expense_id=).',
  parameters: {
    type: 'object',
    properties: { expense_id: { type: 'number', description: 'Expense id' } },
    required: ['expense_id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, '/get_comments', { params: { expense_id: intArg(args, 'expense_id', true) } }),
};

export const createComment: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  description:
    'Post a comment on an expense (POST /create_comment). Visible to everyone involved in the expense, who may be notified.',
  parameters: {
    type: 'object',
    properties: {
      expense_id: { type: 'number', description: 'Expense id' },
      content: { type: 'string', description: 'Comment text' },
    },
    required: ['expense_id', 'content'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, '/create_comment', {
      method: 'POST',
      body: { expense_id: intArg(args, 'expense_id', true), content: strArg(args, 'content', true) },
    }),
};

export const deleteComment: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, irreversible: true } as ToolConfig['annotations'],
  description: 'Delete a comment (POST /delete_comment/{id}). IRREVERSIBLE — there is no restore. Returns the deleted comment.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Comment id' } },
    required: ['id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, `/delete_comment/${intArg(args, 'id', true)}`, { method: 'POST' }),
};
