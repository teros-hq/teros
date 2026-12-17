/**
 * MCAs moved to Agent Apps (AASTN-REQ-17, AASTN-REQ-18).
 *
 * An MCA in the table of `@teros/shared` (`mca/moved`, one file per family)
 * has a replacement served by the Teros Station. Where the Workspace lists
 * the MCA's id in `agent-apps.moved` (or, for datetime, its own boolean flag
 * is on) and a Station serves the replacement,
 * provisioning gives the agents the replacement under the MCA's app name (so
 * the tool names do not change) and treats the MCA as off. Anywhere else, the
 * MCA as before.
 *
 * The MCA stays in the tree for installs without a Station.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { MCA_MOVES, MOVED_MCAS_FLAG, mcaMoveByAppId } from '@teros/shared';
import { isForAgents } from './agent-apps/types';
import { capabilityGroup } from './agent-capabilities';
import type { FeatureFlagService } from './feature-flag-service';
import { currentStationAccess } from './station-access';

/** One moved MCA: its replacement and the older boolean flag that also moves it. */
export interface MovedMca {
  /** The Station app that replaces the MCA. */
  appId: string;
  /** A boolean flag, resolved per Workspace, that moves this MCA on its own (datetime's). */
  flag?: string;
}

/** The move table as MCA id → move, read when called. @spec AASTN-REQ-18 */
export function movedMcaTable(): Readonly<Record<string, MovedMca>> {
  return Object.fromEntries(
    MCA_MOVES.map((m) => [m.mcaId, m.flag ? { appId: m.appId, flag: m.flag } : { appId: m.appId }]),
  );
}

/** @spec AASTN-REQ-17 */
export const MOVED_MCAS: Readonly<Record<string, MovedMca>> = movedMcaTable();

/** The suffix of the name of the side that is not in use while the names swap. */
export const PARKED_SUFFIX = '-moved';

/**
 * Whether a catalog id is the replacement of a moved MCA (its catalog entry is
 * hidden). An app with tools of its own (`app.teros.core`) is not: people
 * install it for itself.
 */
export function isMovedReplacement(catalogId: string): boolean {
  const move = mcaMoveByAppId(catalogId);
  return move !== undefined && !move.ownTools;
}

/**
 * The tools the catalog shows for a Station app: an app with tools of its own
 * shows those, not the MCA's it also serves for a move. A tool only the app's
 * own UI may call is not shown.
 *
 * @spec AASTN-REQ-18, AAUI-REQ-3
 */
export function catalogTools<T extends { name: string; ui?: { visibility?: string[] } }>(catalogId: string, tools: T[]): T[] {
  const own = mcaMoveByAppId(catalogId)?.ownTools;
  return tools.filter((t) => isForAgents(t) && (!own || own.includes(t.name)));
}

/**
 * The MCA ids a flag value lists (anything else lists none). One capability
 * moves as one: listing `mca.teros.bash` or `mca.teros.terminal` lists both.
 */
function listedIds(value: unknown): Set<string> {
  const ids = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  return new Set(ids.flatMap((id) => capabilityGroup(id)));
}

/**
 * The moved MCAs in effect for a Workspace: MCA id → replacement id. Empty
 * when no Station is configured (nothing is read then).
 *
 * A replacement is served when the Station announced it in this process or
 * its catalog entry (written by a Station's discovery) is active: the swap
 * does not flap back to the MCA while the Station is being discovered at boot.
 *
 * @spec AASTN-REQ-17
 * @spec AASTN-REQ-18
 */
export async function movedMcasFor(
  workspaceId: string,
  flags: () => Pick<FeatureFlagService, 'resolve'>,
  inCatalog: (catalogId: string) => Promise<boolean>,
): Promise<Map<string, string>> {
  const moved = new Map<string, string>();
  const station = currentStationAccess();
  if (!station) return moved;
  const resolver = flags();
  const listed = listedIds(await resolver.resolve(MOVED_MCAS_FLAG, { workspaceId }));
  for (const [mcaId, { appId, flag }] of Object.entries(movedMcaTable())) {
    if (!listed.has(mcaId) && !(flag && (await resolver.resolve(flag, { workspaceId })) === true)) continue;
    if (!station.servesApp(appId) && !(await inCatalog(appId))) continue;
    moved.set(mcaId, appId);
  }
  return moved;
}

/** The name a parked app had before it was parked. */
export function unparkedName(name: string): string {
  return name.replace(new RegExp(`${PARKED_SUFFIX}(-\\d+)?$`), '');
}

/** Whether an app name is a parked one. */
export function isParkedName(name: string): boolean {
  return unparkedName(name) !== name;
}

type AfterSwap = (agentId: string) => Promise<void>;

interface SwapTurn {
  workspaceId: string;
  outer?: SwapTurn;
  open: boolean;
  after: Map<AfterSwap, Set<string>>;
}

const swapTurn = new AsyncLocalStorage<SwapTurn>();
const swapTails = new Map<string, Promise<void>>();

function holds(turn: SwapTurn | undefined, workspaceId: string): boolean {
  for (let t = turn; t; t = t.outer) if (t.open && t.workspaceId === workspaceId) return true;
  return false;
}

/** @spec AASTN-REQ-24 */
export async function oneSwapAtATime<T>(workspaceId: string, swap: () => Promise<T>): Promise<T> {
  const outer = swapTurn.getStore();
  if (holds(outer, workspaceId)) return swap();
  const before = swapTails.get(workspaceId) ?? Promise.resolve();
  let done!: () => void;
  const gate = new Promise<void>((resolve) => {
    done = resolve;
  });
  const tail = before.then(() => gate);
  swapTails.set(workspaceId, tail);
  await before;
  const turn: SwapTurn = { workspaceId, outer: outer?.open ? outer : undefined, open: true, after: new Map() };
  try {
    return await swapTurn.run(turn, swap);
  } finally {
    turn.open = false;
    done();
    if (swapTails.get(workspaceId) === tail) swapTails.delete(workspaceId);
    for (const [run, agentIds] of turn.after) {
      for (const agentId of agentIds) {
        await run(agentId).catch((err) => console.error(`[McaService] Refresh of ${agentId} after a swap failed:`, err));
      }
    }
  }
}

/** @spec AASTN-REQ-24 */
export function deferredToSwapEnd(run: AfterSwap, agentId: string): boolean {
  const turn = swapTurn.getStore();
  if (!turn?.open) return false;
  const agentIds = turn.after.get(run) ?? new Set<string>();
  agentIds.add(agentId);
  turn.after.set(run, agentIds);
  return true;
}
