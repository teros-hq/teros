/**
 * `nativeMcaApp()`: the replacement of an MCA served from its native agentapps
 * package (vendored in `vendor/`, built from agentapps `apps/teros-<name>`),
 * not from the MCA's handlers. Same app id, tools and answers; the code is the
 * app's own, written with the SDK only.
 *
 * @spec AASTN-REQ-22
 */

import type { AppEntry } from '@agentapps/station';
import type { McaMove } from '@teros/shared';
import { mcaApp, type McaAppOptions } from './mca-app';
import { appEntry } from '../served-apps';

/**
 * The Station's entry of `move`'s replacement from its native package. Stops
 * the start when the package serves another id than the move's app.
 *
 * @spec AASTN-REQ-22
 */
export async function nativeMcaApp(move: McaMove): Promise<AppEntry> {
  if (!move.native) throw new Error(`${move.mcaId}: its move has no native app`);
  const entry = await appEntry(move.native);
  if (entry.id !== move.appId) {
    throw new Error(`${move.native} serves ${entry.id}, not ${move.appId}, the replacement of ${move.mcaId}`);
  }
  return entry;
}

/**
 * The replacement of `move`: native where `nativeApps` lists the MCA, else the
 * MCA's own code through `mcaApp()`, as before.
 *
 * @spec AASTN-REQ-18
 * @spec AASTN-REQ-22
 */
export async function moveApp(
  move: McaMove,
  nativeApps: readonly string[] | undefined,
  options: McaAppOptions = {},
): Promise<AppEntry> {
  return nativeApps?.includes(move.mcaId) ? nativeMcaApp(move) : mcaApp(move, options);
}
