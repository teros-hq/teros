import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

export interface TriggerIntegrationToolOutput {
  output: unknown;
}

export const triggerIntegrationTool: ToolConfig<
  { integrationId: string; methodName: string; data?: Record<string, unknown> },
  TriggerIntegrationToolOutput
> = {
  description:
    'Call a provider tool on a connected channel (the tools listed by get-integration-settings), e.g. a Reddit upvote or a YouTube function. Returns { output }.',
  parameters: {
    type: 'object',
    properties: {
      integrationId: { type: 'string', description: 'Channel id (from list-channels).' },
      methodName: {
        type: 'string',
        description: 'Tool methodName exactly as listed by get-integration-settings.',
      },
      data: { type: 'object', description: 'Arguments the tool expects (see its definition).' },
    },
    required: ['integrationId', 'methodName'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: false,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const integrationId = requireNonEmpty(args.integrationId, 'integrationId');
    const methodName = requireNonEmpty(args.methodName, 'methodName');
    const config = await resolveConfig(context);
    const result = await postizFetch<{ output?: unknown }>(
      `/public/v1/integration-trigger/${encodeURIComponent(integrationId)}`,
      {
        config,
        method: 'POST',
        body: { methodName, data: args.data ?? {} },
        signal: context.signal,
      },
    );
    return { output: result?.output ?? result };
  },
};
