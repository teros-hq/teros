import type { ToolConfig } from '@teros/mca-sdk';
import { validateAgentId } from './utils';

export const agentUpdate: ToolConfig = {
  annotations: { readOnlyHint: false },
  description: "Update an existing agent's properties.",
  parameters: {
    type: 'object',
    properties: {
      agentId: {
        type: 'string',
        description: 'The agent ID to update',
      },
      name: {
        type: 'string',
        description: 'New short name',
      },
      fullName: {
        type: 'string',
        description: 'New full name',
      },
      role: {
        type: 'string',
        description: 'New role description',
      },
      intro: {
        type: 'string',
        description: 'New introduction text',
      },
      responseStyle: {
        type: 'string',
        description: "Response style (e.g., 'friendly', 'professional', 'concise')",
      },
      avatarUrl: {
        type: 'string',
        description: 'URL of the agent avatar image',
      },
      context: {
        type: 'string',
        description:
          'Agent-specific context that gets injected into the system prompt. Use this to provide agent-specific instructions, guidelines, or knowledge. Supports markdown.',
      },
      runner: {
        type: ['string', 'null'],
        enum: ['claude-code', null],
        description:
          "Claude Code runner (CCR). 'claude-code' makes this agent have no LLM core of its own: every To Do task assigned to it is worked by a Claude Code session in the workspace's terminal host, reporting back through the tasks MCP endpoint. null turns it back into a normal LLM-backed agent. Omit the field to leave the flag untouched.",
      },
    },
    required: ['agentId'],
  },
  handler: async (args, context) => {
    const agentId = args.agentId as string;
    await validateAgentId(agentId, context);
    // CCR-REQ-1: `runner` is tri-state — absent leaves the flag as it is,
    // null clears it, 'claude-code' sets it. An explicit undefined would be
    // indistinguishable from absent, so the key is only spread when present.
    const runner =
      args.runner === null || args.runner === 'claude-code'
        ? (args.runner as 'claude-code' | null)
        : undefined
    if (args.runner !== undefined && runner === undefined) {
      throw new Error(
        `Unsupported runner: ${String(args.runner)}. Accepted values: 'claude-code' or null.`,
      )
    }
    return context.agentUpdate(agentId, {
      name: args.name as string | undefined,
      fullName: args.fullName as string | undefined,
      role: args.role as string | undefined,
      intro: args.intro as string | undefined,
      responseStyle: args.responseStyle as string | undefined,
      avatarUrl: args.avatarUrl as string | undefined,
      context: args.context as string | undefined,
      ...(args.runner !== undefined ? { runner } : {}),
    });
  },
};
