/**
 * `app.teros.datetime`: the eight tools of `mca.teros.datetime` served by the
 * Station. The handlers are the MCA's own (imported from its sources in the
 * MCAs directory, not rewritten), so the MCA keeps working on its own and both
 * answer the same.
 *
 * A handler returns the MCA shape `{ content: [{ type: 'text', text }] }`;
 * the app answers its text, so the agent reads exactly what the MCA gives.
 *
 * @spec AASTN-REQ-17
 */

import type { AppEntry } from '@agentapps/station';
import { mcaMoveOf } from '@teros/shared';
import { handlersModuleUrl, mcaApp } from './mca-app';

export const DATETIME_APP_ID = 'app.teros.datetime';
/** The MCA this app replaces where the Workspace's flag is on. */
export const DATETIME_MCA_ID = 'mca.teros.datetime';

/** One MCA tool as the app needs it. */
export interface McaTool {
  description: string;
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  annotations?: Record<string, unknown>;
  handler: (args: Record<string, unknown>, ctx: never) => unknown;
}

/**
 * The MCA's tools, in its order. Loaded from the move's module path at run
 * time (a computed specifier), so the Station's typecheck does not compile the
 * MCA's sources and their own SDK.
 */
export async function mcaTools(): Promise<Array<{ name: string; tool: McaTool }>> {
  const move = mcaMoveOf(DATETIME_MCA_ID);
  if (!move) throw new Error(`${DATETIME_MCA_ID} is not in the move table`);
  const mod = (await import(handlersModuleUrl(move))) as {
    TOOL_REGISTRY: Array<{ name: string; tool: McaTool }>;
  };
  return mod.TOOL_REGISTRY;
}

/** The text an MCA tool result carries (its `content` text items, joined). */
export function mcaText(result: unknown): unknown {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | null)?.content;
  if (!Array.isArray(content)) return result;
  return content
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('');
}

/**
 * The Station's entry of `app.teros.datetime`: its line of the move table
 * (`handlers` mode) served by `mcaApp()`.
 *
 * @spec AASTN-REQ-17
 * @spec AASTN-REQ-18
 */
export async function datetimeApp(): Promise<AppEntry> {
  const move = mcaMoveOf(DATETIME_MCA_ID);
  if (!move) throw new Error(`${DATETIME_MCA_ID} is not in the move table`);
  return mcaApp(move);
}
