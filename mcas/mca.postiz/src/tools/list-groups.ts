import type { ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { resolveConfig } from './_config';

const VERSION = '1.0.0';

interface RawGroup {
  id: string;
  name: string;
}

export interface ListGroupsOutput {
  total: number;
  groups: RawGroup[];
}

export const listGroups: ToolConfig<Record<string, never>, ListGroupsOutput> = {
  description:
    'List the customer groups of the Postiz organization (used to organize channels). Returns { total, groups: [{ id, name }] }.',
  parameters: { type: 'object', properties: {} },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (_args, context) => {
    const config = await resolveConfig(context);
    const raw = await postizFetch<RawGroup[]>('/public/v1/groups', {
      config,
      signal: context.signal,
    });
    const list = Array.isArray(raw) ? raw : [];
    return { total: list.length, groups: list };
  },
};
