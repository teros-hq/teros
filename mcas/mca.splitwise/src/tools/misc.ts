import { splitwiseRequest } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

export const getCurrencies: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'List the currencies Splitwise supports (GET /get_currencies). Mostly ISO 4217, but also pending/colloquial codes (e.g. BTC). Use these codes for currency_code on expenses.',
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => splitwiseRequest(context, '/get_currencies'),
};

export const getCategories: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'List expense categories with their subcategories (GET /get_categories). Expenses MUST use a SUBcategory id, not a parent category id; for a generic parent use its "Other" subcategory.',
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => splitwiseRequest(context, '/get_categories'),
};
