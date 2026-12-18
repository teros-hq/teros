import type { HttpToolConfig as ToolConfig, ToolContext } from '@teros/mca-sdk';
import { CURRENT_CHANNEL_ID, getWsClient, isWsConnected, type SearchMessagesResult } from '../lib';

export const searchMessages: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'Search for text in the messages of past conversations of this workspace (a superagent: of every workspace). Returns matches grouped by channel with context snippets.',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Text to search for (case-insensitive, minimum 2 characters)',
      },
      workspaceId: {
        type: 'string',
        description: 'Optional, for superagents: the workspace to look in. Without it, a superagent looks in all of them. An agent of a workspace always looks in its own.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of results to return (default: 50, max: 100)',
      },
    },
    required: ['query'],
  },
  handler: async (args, context: ToolContext) => {
    const wsClient = getWsClient();
    if (!isWsConnected()) {
      throw new Error('Not connected to backend. Please try again in a moment.');
    }

    const query = args?.query as string;
    const limit = Math.min((args?.limit as number) || 50, 100);

    if (!query || query.length < 2) {
      throw new Error('Query must be at least 2 characters');
    }

    const result = await wsClient.queryConversations<SearchMessagesResult>('search_messages', {
      query,
      limit,
      workspaceId: args?.workspaceId as string | undefined,
      excludeChannelId: CURRENT_CHANNEL_ID,
      // Caller channel — lets the backend gate personal history out of a shared context.
      callerChannelId: context.execution.channelId,
    }, undefined, context.execution);

    return {
      success: true,
      query,
      totalMatches: result.totalMatches,
      channelsWithMatches: result.results.length,
      results: result.results,
    };
  },
};
