import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { rememberChannelNetworks, resolveConfig } from './_config';
import { optionalString } from '../lib/validation';

const VERSION = '1.0.0';

interface RawIntegration {
  id: string;
  name: string;
  identifier: string;
  picture?: string | null;
  disabled?: boolean;
  profile?: string | null;
  customer?: { id: string; name: string } | null;
}

export interface Channel {
  id: string;
  name: string;
  identifier: string;
  picture: string | null;
  disabled: boolean;
  profile: string | null;
  group: { id: string; name: string } | null;
}

export interface ListChannelsOutput {
  total: number;
  channels: Channel[];
}

function curate(i: RawIntegration): Channel {
  return {
    id: i.id,
    name: i.name,
    identifier: i.identifier,
    picture: i.picture ?? null,
    disabled: i.disabled ?? false,
    profile: i.profile ?? null,
    group: i.customer ? { id: i.customer.id, name: i.customer.name } : null,
  };
}

/** @spec PZSET-REQ-2 */
export const listChannels: ToolConfig<{ group?: string }, ListChannelsOutput> = {
  description:
    'List the connected social channels (integrations) of the Postiz organization, optionally filtered by customer group. Returns { total, channels: [{ id, name, identifier, picture, disabled, profile, group }] }. Call this first to discover channel ids for posting.',
  parameters: {
    type: 'object',
    properties: {
      group: {
        type: 'string',
        description: 'Optional customer group id to filter by (from list-groups).',
      },
    },
  },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (args, context) => {
    const group = optionalString(args.group, 'group');
    const config = await resolveConfig(context);
    const raw = await postizFetch<RawIntegration[]>('/public/v1/integrations', {
      config,
      query: { group },
      signal: context.signal,
    });
    const list = Array.isArray(raw) ? raw : [];
    if (!group) rememberChannelNetworks(config, list);
    return { total: list.length, channels: list.map(curate) };
  },
};
