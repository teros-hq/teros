import { flattenUserShares, intArg, moneyArg, splitwiseRequest, strArg } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

const REPEAT_INTERVALS = ['never', 'weekly', 'fortnightly', 'monthly', 'yearly'];

const SHARE_ITEM = {
  type: 'object',
  description:
    'One participant. Identify with user_id OR (email + first_name + last_name). paid_share/owed_share are decimal strings with 2 decimals.',
  properties: {
    user_id: { type: 'number' },
    email: { type: 'string' },
    first_name: { type: 'string' },
    last_name: { type: 'string' },
    paid_share: { type: 'string', description: 'Amount this user paid, e.g. "25.00"' },
    owed_share: { type: 'string', description: 'Amount this user owes, e.g. "12.50"' },
  },
  required: ['paid_share', 'owed_share'],
};

/** Properties shared by create-expense and update-expense. */
const COMMON_PROPS = {
  cost: { type: 'string', description: 'Total cost as a decimal string with at most 2 decimals, e.g. "25.00"' },
  description: { type: 'string', description: 'Short description of the expense' },
  details: { type: 'string', description: 'Notes' },
  date: { type: 'string', description: 'When the expense happened (ISO 8601 date-time). May differ from created_at.' },
  repeat_interval: { type: 'string', enum: REPEAT_INTERVALS, description: 'Recurrence' },
  currency_code: { type: 'string', description: 'Currency code; must be in get-currencies' },
  category_id: {
    type: 'number',
    description:
      'Category id from get-categories. MUST be a SUBcategory id, not a parent category (use the "Other" subcategory for a generic parent).',
  },
};

const RECEIPT_NOTE =
  'Receipts: the Splitwise API v3.0 documents receipts only as a read-only field of the expense object (expense.receipt.original/large); it has no documented upload parameter, so receipts cannot be attached through this tool.';

/** Build the body fields shared by create/update from args. Only provided fields are included. */
function commonBody(args: Record<string, unknown>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const cost = moneyArg(args, 'cost');
  if (cost !== undefined) body.cost = cost;
  for (const key of ['description', 'details', 'date', 'currency_code']) {
    const v = strArg(args, key);
    if (v !== undefined) body[key] = v;
  }
  const repeat = strArg(args, 'repeat_interval');
  if (repeat !== undefined) {
    if (!REPEAT_INTERVALS.includes(repeat)) {
      throw new Error(`repeat_interval must be one of: ${REPEAT_INTERVALS.join(', ')}.`);
    }
    body.repeat_interval = repeat;
  }
  const category = intArg(args, 'category_id');
  if (category !== undefined) body.category_id = category;
  return body;
}

export const getExpense: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'Get one expense by id (GET /get_expense/{id}): shares, repayments, category, comments count, receipt URLs.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Expense id' } },
    required: ['id'],
  },
  handler: async (args, context) => splitwiseRequest(context, `/get_expense/${intArg(args, 'id', true)}`),
};

export const listExpenses: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    "List the current user's expenses (GET /get_expenses). If group_id is given, friend_id is IGNORED. group_id 0 = expenses outside any group. Dates are ISO 8601. Paginate with limit (server default 20) and offset.",
  parameters: {
    type: 'object',
    properties: {
      group_id: { type: 'number', description: 'Only expenses in this group (0 = outside any group). Overrides friend_id.' },
      friend_id: { type: 'number', description: 'Only expenses between you and this user' },
      dated_after: { type: 'string', description: 'Expense date >= this ISO 8601 date-time' },
      dated_before: { type: 'string', description: 'Expense date < this ISO 8601 date-time' },
      updated_after: { type: 'string', description: 'Last updated after this ISO 8601 date-time' },
      updated_before: { type: 'string', description: 'Last updated before this ISO 8601 date-time' },
      limit: { type: 'number', description: 'Max results (server default 20)' },
      offset: { type: 'number', description: 'Pagination offset (default 0)' },
    },
  },
  handler: async (args, context) =>
    splitwiseRequest(context, '/get_expenses', {
      params: {
        group_id: intArg(args, 'group_id'),
        friend_id: intArg(args, 'friend_id'),
        dated_after: strArg(args, 'dated_after'),
        dated_before: strArg(args, 'dated_before'),
        updated_after: strArg(args, 'updated_after'),
        updated_before: strArg(args, 'updated_before'),
        limit: intArg(args, 'limit'),
        offset: intArg(args, 'offset'),
      },
    }),
};

export const createExpense: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  description:
    'Create an expense (POST /create_expense). Two split modes: (1) split_equally=true with a group_id > 0 — you are the payer and the cost is split equally among the group members; (2) explicit `users` shares, each with paid_share and owed_share (group_id 0 = expense outside any group). The two modes are mutually exclusive. Splitwise answers HTTP 200 even when it created nothing: a non-empty `errors` is raised as an error here. category_id must be a SUBcategory id (see get-categories); currency_code must be in get-currencies; paid_shares must sum to cost and owed_shares must sum to cost. ' +
    RECEIPT_NOTE,
  parameters: {
    type: 'object',
    properties: {
      ...COMMON_PROPS,
      group_id: { type: 'number', description: 'Group id; 0 = expense outside any group (explicit shares only)' },
      split_equally: { type: 'boolean', description: 'Split equally among the group members (requires group_id > 0, no users)' },
      users: { type: 'array', description: 'Explicit shares (flattened internally to users__{index}__{property})', items: SHARE_ITEM },
    },
    required: ['cost', 'description', 'group_id'],
  },
  handler: async (args, context) => {
    const body = commonBody(args);
    if (body.cost === undefined) throw new Error('cost is required.');
    if (body.description === undefined) throw new Error('description is required.');
    const group_id = intArg(args, 'group_id', true);
    body.group_id = group_id;

    const splitEqually = args.split_equally === true;
    const hasUsers = args.users !== undefined;
    if (splitEqually && hasUsers) throw new Error('split_equally and users are mutually exclusive.');
    if (splitEqually) {
      if (group_id === 0) throw new Error('split_equally requires a real group_id (not 0).');
      body.split_equally = true;
    } else if (hasUsers) {
      Object.assign(body, flattenUserShares(args.users));
    } else {
      throw new Error('Provide split_equally=true (with group_id) or a users array of shares.');
    }
    return splitwiseRequest(context, '/create_expense', { method: 'POST', body });
  },
};

export const updateExpense: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description:
    'Update an expense (POST /update_expense/{id}). Send only the fields that change. WARNING: if `users` is provided, ALL existing shares of the expense are OVERWRITTEN with the list you send — include every participant. group_id 0 = outside any group. category_id must be a SUBcategory id. Splitwise answers HTTP 200 even on failure: a non-empty `errors` is raised as an error here.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'number', description: 'Expense id to update' },
      ...COMMON_PROPS,
      group_id: { type: 'number', description: 'Group id; 0 = outside any group' },
      users: { type: 'array', description: 'Replacement shares — OVERWRITES ALL existing shares', items: SHARE_ITEM },
    },
    required: ['id'],
  },
  handler: async (args, context) => {
    const id = intArg(args, 'id', true);
    const body = commonBody(args);
    const group_id = intArg(args, 'group_id');
    if (group_id !== undefined) body.group_id = group_id;
    if (args.users !== undefined) Object.assign(body, flattenUserShares(args.users));
    if (Object.keys(body).length === 0) throw new Error('Provide at least one field to update.');
    return splitwiseRequest(context, `/update_expense/${id}`, { method: 'POST', body });
  },
};

export const deleteExpense: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  description:
    'Delete an expense (POST /delete_expense/{id}). Reversible with restore-expense. Splitwise answers HTTP 200 even on failure (e.g. already deleted): success=false is raised as an error here.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Expense id' } },
    required: ['id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, `/delete_expense/${intArg(args, 'id', true)}`, { method: 'POST' }),
};

export const restoreExpense: ToolConfig = {
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  description:
    'Restore a deleted expense (POST /undelete_expense/{id}). Splitwise answers HTTP 200 even on failure: success=false is raised as an error here.',
  parameters: {
    type: 'object',
    properties: { id: { type: 'number', description: 'Expense id' } },
    required: ['id'],
  },
  handler: async (args, context) =>
    splitwiseRequest(context, `/undelete_expense/${intArg(args, 'id', true)}`, { method: 'POST' }),
};
