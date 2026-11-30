/**
 * Tool definition helper. Every Jira tool takes an optional `site` argument
 * (which Atlassian site to call — see the README "multi-site decision").
 */

import type { ToolConfig } from '@teros/mca-sdk';
import { strArg } from '../lib/index.js';
import type { Args } from '../lib/index.js';

type Annotations = NonNullable<ToolConfig['annotations']>;
type Json = Record<string, unknown>;

export const SITE_PARAM = {
  type: 'string',
  description:
    'Atlassian site to use: site URL or host (e.g. "acme.atlassian.net"), site name or cloudId. Optional when the account reaches a single site or a site is pinned in the app settings; REQUIRED when several sites are accessible (the error lists them).',
};

/** Read-only. */
export const READ: Annotations = { readOnlyHint: true };
/** Create / non-idempotent write: always confirmed by the human. */
export const WRITE: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, alwaysAsk: true };
/** Idempotent write (same call twice = same end state): always confirmed. */
export const WRITE_IDEMPOTENT: Annotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, alwaysAsk: true };
/** Irreversible delete: always confirmed, badge in UI. */
export const DELETE: Annotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  irreversible: true,
  alwaysAsk: true,
};

export function defineTool(config: {
  description: string;
  annotations: Annotations;
  properties?: Json;
  required?: string[];
  handler: (args: Args, context: Parameters<ToolConfig['handler']>[1], site: string | undefined) => Promise<unknown>;
}): ToolConfig {
  const parameters: Json = {
    type: 'object',
    properties: { ...(config.properties ?? {}), site: SITE_PARAM },
  };
  if (config.required && config.required.length > 0) parameters.required = config.required;
  return {
    annotations: config.annotations,
    description: config.description,
    parameters: parameters as ToolConfig['parameters'],
    handler: async (args, context) => config.handler(args as Args, context, strArg(args as Args, 'site', false)),
  };
}

// Reusable parameter schemas ---------------------------------------------------

export const issueIdOrKey = {
  type: 'string',
  description: 'Issue key (e.g. "PROJ-123") or numeric issue id',
};
export const startAt = { type: 'number', description: 'Index of the first item to return (offset pagination, default 0)' };
export const maxResults = { type: 'number', description: 'Max items per page (Jira caps this; the response echoes the effective maxResults)' };
export const expandList = (what: string) => ({
  type: 'array',
  items: { type: 'string' },
  description: `Optional expansions (${what})`,
});
export const fieldsList = {
  type: 'array',
  items: { type: 'string' },
  description:
    'Fields to return, e.g. ["summary","status","assignee"]. Also "*all", "*navigable" (default), "-description" to exclude. Request only what you need — full issues are large.',
};
export const richText = (what: string) => ({
  description: `${what}. Plain string (converted to an ADF document: blank-line separated paragraphs, single newlines = line breaks, NO Markdown) OR an ADF document object {"type":"doc","version":1,"content":[...]} sent verbatim (mentions, lists, code blocks).`,
  oneOf: [{ type: 'string' }, { type: 'object' }],
});
