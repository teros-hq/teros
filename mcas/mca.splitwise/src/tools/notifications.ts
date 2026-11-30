import { intArg, splitwiseRequest, strArg } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

export const getNotifications: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'Get recent activity on the account, newest first (GET /get_notifications). `content` is HTML (only <strong>, <strike>, <small>, <br>, <font>). `type` codes (incomplete list — new ones may appear without warning): 0 expense added, 1 expense updated, 2 expense deleted, 3 comment added, 4 added to group, 5 removed from group, 6 group deleted, 7 group settings changed, 8 added as friend, 9 removed as friend, 10 news (URL included), 11 debt simplification, 12 group undeleted, 13 expense undeleted, 14 group currency conversion, 15 friend currency conversion. limit 0/omitted = server maximum (large for old updated_after on busy accounts).',
  parameters: {
    type: 'object',
    properties: {
      updated_after: { type: 'string', description: 'Only notifications after this ISO 8601 date-time' },
      limit: { type: 'number', description: 'Max notifications; omit or 0 for the maximum' },
    },
  },
  handler: async (args, context) =>
    splitwiseRequest(context, '/get_notifications', {
      params: { updated_after: strArg(args, 'updated_after'), limit: intArg(args, 'limit') },
    }),
};
