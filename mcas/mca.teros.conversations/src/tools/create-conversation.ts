import type { HttpToolConfig as ToolConfig, ToolContext } from '@teros/mca-sdk';
import { type CreateChannelResult, getWsClient, isWsConnected } from '../lib';

/**
 * create-conversation: a new, normal conversation with an agent in the
 * workspace of the conversation that calls, or in the one a superagent names
 * (the backend refuses another workspace to any other agent). It sends no
 * message and wakes nobody; nothing comes back to the
 * calling conversation.
 * @spec APO-REQ-4
 * @spec APO-REQ-5
 */
export const createConversation: ToolConfig = {
  // safeWriteHint: creates a conversation owned by the caller — reversible
  // (deletable) and private. send-message is deliberately NOT safe-write: it has
  // a visible effect in another channel.
  annotations: { readOnlyHint: false, safeWriteHint: true },
  description:
    'Create a new conversation with a specific agent in this workspace (a superagent can name another), listed like any other conversation. It sends no message, nothing wakes the agent, and nothing comes back to this conversation; to give it work, use send-message with the returned channel ID. To get another agent to do something, create a task assigned to that agent instead: its autoplay starts it.',
  parameters: {
    type: 'object',
    properties: {
      agentId: {
        type: 'string',
        description: 'The ID of the agent to start a conversation with',
      },
      name: {
        type: 'string',
        description: 'Optional name for the conversation',
      },
      workspaceId: {
        type: 'string',
        description: 'Optional, for superagents: the workspace to create it in. Defaults to the workspace of this conversation.',
      },
    },
    required: ['agentId'],
  },
  handler: async (args, context: ToolContext) => {
    const wsClient = getWsClient();
    if (!isWsConnected()) {
      throw new Error('Not connected to backend. Please try again in a moment.');
    }

    const agentId = args?.agentId as string;
    const name = args?.name as string | undefined;

    if (!agentId) {
      throw new Error('agentId is required');
    }

    const result = await wsClient.queryConversations<CreateChannelResult>('create_channel', {
      agentId,
      name,
      workspaceId: args?.workspaceId as string | undefined,
      // The calling conversation: its workspace is where the new one is created unless a superagent names another.
      callerChannelId: context.execution.channelId,
    }, undefined, context.execution);

    return {
      success: true,
      channel: result,
    };
  },
};
