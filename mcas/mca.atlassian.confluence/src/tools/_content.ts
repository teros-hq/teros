/**
 * Shared helpers for versioned content (pages, blogposts, comments).
 *
 * THE CONFLUENCE FOOTGUN: every update (PUT) must carry `version.number` = (current version + 1).
 * Send the current number, or a stale one, and Confluence answers 409 / 400. These helpers read the
 * live version first and bump it, so agents never have to know. `expectedVersion` gives optimistic
 * locking: if given and different from what the server has NOW, nothing is written.
 */

import type { ToolContext } from '@teros/mca-sdk';
import { confluence } from '../lib/index.js';

export interface CurrentContent {
  id: string;
  title?: string;
  status?: string;
  spaceId?: string;
  versionNumber: number;
  raw: Record<string, unknown>;
}

/** Fetch id/title/status/version of a page/blogpost/comment (no body: cheap). */
export async function fetchCurrent(
  context: ToolContext,
  path: string,
  site: string | undefined,
  label: string,
): Promise<CurrentContent> {
  const raw = (await confluence(context, path, { site })) as Record<string, unknown>;
  const version = raw.version as { number?: unknown } | undefined;
  if (!version || typeof version.number !== 'number') {
    throw new Error(`Could not read the current version number of ${label} from GET ${path} (response had no version.number); refusing to guess it.`);
  }
  return {
    id: String(raw.id),
    title: typeof raw.title === 'string' ? raw.title : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    spaceId: raw.spaceId === undefined ? undefined : String(raw.spaceId),
    versionNumber: version.number,
    raw,
  };
}

/** Optimistic lock: refuse to write over a version the caller has not seen. */
export function assertExpectedVersion(current: CurrentContent, expected: number | undefined, label: string): void {
  if (expected !== undefined && expected !== current.versionNumber) {
    throw new Error(
      `Version conflict: you expected ${label} to be at version ${expected}, but it is at version ${current.versionNumber} now (someone edited it in between). ` +
        'Nothing was written. Re-read it (get-* tool), merge your change on top of the new content, and retry.',
    );
  }
}

/** Attach the version bookkeeping to a write response so the agent sees what happened. */
export function withVersionInfo(result: unknown, from: number): unknown {
  if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
    const r = result as Record<string, unknown>;
    const to = (r.version as { number?: number } | undefined)?.number ?? from + 1;
    return { ...r, versionBump: { from, to } };
  }
  return result;
}

export const EXPECTED_VERSION_PARAM = {
  type: 'number',
  description:
    'Optimistic lock (optional): the version number you last READ. If the live version differs, nothing is written and an explicit conflict error is returned. Omit to update on top of whatever is current.',
};
export const VERSION_MESSAGE_PARAM = { type: 'string', description: 'Optional version message (the "change note" shown in page history)' };
