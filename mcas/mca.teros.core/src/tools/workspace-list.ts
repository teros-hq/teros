import type { ToolConfig } from '@teros/mca-sdk';

export const workspaceList: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'List the workspaces the user owns or is a member of. An agent of a workspace gets its own workspace only.',
  parameters: {
    type: 'object',
    properties: {},
  },
  handler: async (args, context) => {
    const data = await context.workspaceList();
    return data;
  },
};
