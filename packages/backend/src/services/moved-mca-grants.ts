/**
 * Whose grants count for an MCA app that a `relay` move parked (AASTN-REQ-18).
 *
 * While a relay move is on, the agents' grants are on the replacement
 * (`app.teros.x`) and the MCA app, parked, has none; yet the MCA's container
 * still runs the calls and reports the agent it serves (WebSocket `actor`
 * hints, the terminal's agent id). Checks that validate that agent against
 * the calling app's grants look at the replacement's grants too, so they
 * answer what they answered before the move.
 *
 * @spec AASTN-REQ-18
 */

import { mcaMoveOf } from '@teros/shared';
import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../db';

/** The apps whose grants stand for `app`'s: itself, plus its relay replacement's apps in the same owner. */
export async function grantHolderAppIds(
  db: Db,
  app: { appId: string; mcaId?: string; ownerId?: string },
): Promise<string[]> {
  const move = app.mcaId ? mcaMoveOf(app.mcaId) : undefined;
  if (move?.mode !== 'relay' || !app.ownerId) return [app.appId];
  const replacements = await collection(db, COLLECTIONS.apps)
    .find({ mcaId: move.appId, ownerId: app.ownerId }, { projection: { appId: 1, relayOf: 1 } })
    .toArray();
  // AASTN-REQ-20: a replacement made for one installed app stands for that app only.
  return [
    app.appId,
    ...replacements.filter((r) => !r.relayOf || r.relayOf === app.appId).map((r) => String(r.appId)),
  ];
}

/**
 * The agents granted `app`, as `{ agentId }` rows: today's query on the app
 * alone. Only when the app has no grant and is the MCA app of a relay move are
 * its replacement's grants read (`mcaId` and `ownerId` are looked up when not
 * given).
 *
 * @spec AASTN-REQ-18
 */
export async function grantsOfMcaApp(
  db: Db,
  app: { appId: string; mcaId?: string; ownerId?: string },
  limit?: number,
): Promise<Array<{ agentId: string }>> {
  const access = collection(db, COLLECTIONS.agentAppAccess);
  const query = async (appIds: string[]) => {
    const cursor = access.find(
      appIds.length === 1 ? { appId: appIds[0] } : { appId: { $in: appIds } },
      { projection: { agentId: 1 } },
    );
    return (await (limit ? cursor.limit(limit) : cursor).toArray()).map((g) => ({ agentId: String(g.agentId) }));
  };
  const own = await query([app.appId]);
  if (own.length > 0) return own;
  const known =
    app.mcaId !== undefined && app.ownerId !== undefined
      ? app
      : await collection(db, COLLECTIONS.apps).findOne({ appId: app.appId }, { projection: { mcaId: 1, ownerId: 1 } });
  if (!known?.mcaId || mcaMoveOf(String(known.mcaId))?.mode !== 'relay') return own;
  const holders = await grantHolderAppIds(db, {
    appId: app.appId,
    mcaId: String(known.mcaId),
    ownerId: known.ownerId ? String(known.ownerId) : undefined,
  });
  if (holders.length === 1) return own;
  const seen = new Set<string>();
  return (await query(holders)).filter((g) => !seen.has(g.agentId) && seen.add(g.agentId));
}
