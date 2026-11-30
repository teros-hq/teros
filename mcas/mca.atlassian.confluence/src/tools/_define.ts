/**
 * Tool definition helper. Every Confluence tool takes an optional `site` argument
 * (which Atlassian site to call — same multi-site decision as mca.atlassian.jira).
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
/** Overwrites existing content (update with replace semantics): destructive hint + always confirmed. */
export const OVERWRITE: Annotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, alwaysAsk: true };
/** Delete that can be permanent: always confirmed, badge in UI. */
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

export const limit = { type: 'number', description: 'Max items per page (Confluence caps this; server default 25, usually max 250)' };
export const cursor = {
  type: 'string',
  description: 'Pagination cursor: pass the `nextCursor` of the previous response (same other arguments) to get the next page. Absent `nextCursor` = last page.',
};
export const bodyFormatRead = {
  type: 'string',
  enum: ['storage', 'atlas_doc_format'],
  description: 'Include the body in this representation. OMITTED = no body is returned (Confluence default) — request it explicitly when you need the content.',
};
export const idParam = (what: string) => ({ type: 'string', description: `${what} (numeric id, e.g. "123456")` });
