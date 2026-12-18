import type { HttpToolConfig as ToolConfig, ToolContext } from '@teros/mca-sdk';
import { CURRENT_CHANNEL_ID, getWsClient, isWsConnected, type ListChannelsResult } from '../lib';

export const listChannels: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'List past conversations of this workspace (a superagent can name another, or "*" for every workspace). Returns channel names, agents, workspace, and last message preview.',
  parameters: {
    type: 'object',
    properties: {
      status: {
        type: 'string',
        enum: ['active', 'closed'],
        description: 'Filter by channel status',
      },
      workspaceId: {
        type: 'string',
        description: 'Optional, for superagents: the workspace to look in, or "*" for every workspace of the person. Defaults to the workspace of this conversation. An agent of a workspace always looks in its own.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of channels to return (default: 20)',
      },
    },
  },
  handler: async (args, context: ToolContext) => {
    const wsClient = getWsClient();
    if (!isWsConnected()) {
      throw new Error('Not connected to backend. Please try again in a moment.');
    }

    const status = args?.status as 'active' | 'closed' | undefined;
    const limit = (args?.limit as number) || 20;

    const result = await wsClient.queryConversations<ListChannelsResult>('list_channels', {
      status,
      limit,
      workspaceId: args?.workspaceId as string | undefined,
      excludeChannelId: CURRENT_CHANNEL_ID,
      agentId: context.execution.agentId,
      // Caller channel — lets the backend gate personal history out of a shared context.
      callerChannelId: context.execution.channelId,
    }, undefined, context.execution);

    return {
      success: true,
      total: result.total,
      channels: result.channels,
    };
  },
};
