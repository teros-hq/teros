import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';
import { requireNonEmpty } from '../lib/validation';

const VERSION = '1.0.0';

interface RawSettings {
  output?: {
    rules?: string;
    maxLength?: number;
    settings?: unknown;
    tools?: unknown[];
  };
}

export interface IntegrationSettingsOutput {
  rules: string;
  maxLength: number;
  settings: unknown;
  tools: unknown[];
}

export const getIntegrationSettings: ToolConfig<{ integrationId: string }, IntegrationSettingsOutput> = {
  description:
    'Get the posting rules of a channel\'s provider: content rules, max length, the settings schema and the provider tools available. Use it before create-post to respect the platform limits.',
  parameters: {
    type: 'object',
    properties: {
      integrationId: { type: 'string', description: 'Channel id (from list-channels).' },
    },
    required: ['integrationId'],
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const integrationId = requireNonEmpty(args.integrationId, 'integrationId');
    const config = await resolveConfig(context);
    const raw = await postizFetch<RawSettings>(
      `/public/v1/integration-settings/${encodeURIComponent(integrationId)}`,
      { config, signal: context.signal },
    );
    const out = raw?.output ?? {};
    return {
      rules: typeof out.rules === 'string' ? out.rules : '',
      maxLength: typeof out.maxLength === 'number' ? out.maxLength : 0,
      settings: out.settings ?? {},
      tools: Array.isArray(out.tools) ? out.tools : [],
    };
  },
};
