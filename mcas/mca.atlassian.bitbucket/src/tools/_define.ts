/**
 * Tool definition helper. Every Bitbucket tool takes an optional `workspace`
 * argument (Bitbucket's name for a GitHub "owner"); the pinned
 * BITBUCKET_WORKSPACE of the connection is the default.
 */

import type { ToolConfig } from '@teros/mca-sdk';
import { resolveWorkspace, strArg } from '../lib/index.js';
import type { Args } from '../lib/index.js';

type Annotations = NonNullable<ToolConfig['annotations']>;
type Json = Record<string, unknown>;

export const WORKSPACE_PARAM = {
  type: 'string',
  description:
    'Workspace slug (the first part of bitbucket.org/<workspace>/<repo>; Bitbucket\'s equivalent of a GitHub owner). Optional when a default workspace is pinned in the app settings.',
};
export const REPO_PARAM = {
  type: 'string',
  description: 'Repository slug (the second part of bitbucket.org/<workspace>/<repo>)',
};
export const PAGE_PARAMS = {
  page: { type: 'number', description: 'Page number (1-based, default 1)' },
  pagelen: { type: 'number', description: 'Items per page (Bitbucket default 10, max 100 for most collections)' },
};

/** Read-only. */
export const READ: Annotations = { readOnlyHint: true };
/** Ordinary write (reversible-ish, scoped to one object). */
export const WRITE: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
/** Real-world action: merges code, starts/stops CI, commits to a branch, creates a repository. Always confirmed by the human. */
export const WRITE_ASK: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, alwaysAsk: true };

export function defineTool(config: {
  description: string;
  annotations: Annotations;
  properties?: Json;
  required?: string[];
  /** false for tools that take no workspace (get-user). Default true. */
  workspace?: boolean;
  handler: (args: Args, context: Parameters<ToolConfig['handler']>[1], workspace: string) => Promise<unknown>;
}): ToolConfig {
  const withWorkspace = config.workspace !== false;
  const parameters: Json = {
    type: 'object',
    properties: withWorkspace ? { workspace: WORKSPACE_PARAM, ...(config.properties ?? {}) } : { ...(config.properties ?? {}) },
  };
  if (config.required && config.required.length > 0) parameters.required = config.required;
  return {
    annotations: config.annotations,
    description: config.description,
    parameters: parameters as ToolConfig['parameters'],
    handler: async (args, context) => {
      const a = args as Args;
      const workspace = withWorkspace ? await resolveWorkspace(context, strArg(a, 'workspace', false)) : '';
      return config.handler(a, context, workspace);
    },
  };
}

export const repoProps = { repo: REPO_PARAM };
