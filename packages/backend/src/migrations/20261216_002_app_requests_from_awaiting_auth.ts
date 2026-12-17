import type { Collection, Db, Filter } from "mongodb"
import { newId } from "../db"
import type { AppRequestAsker, AppRequestRecord } from "../services/app-requests/app-request-record"
import type { Migration } from "./types.js"

const NAMESPACE_NOT_FOUND = 26
const DUPLICATE_KEY = 11000

const sameOpen = (r: AppRequestRecord): Filter<AppRequestRecord> =>
  ({
    workspaceId: r.workspaceId,
    userId: r.userId,
    mcaId: r.mcaId,
    status: "open",
    onlyAppId: { $in: [r.onlyAppId, null] },
  }) as Filter<AppRequestRecord>

async function store(col: Collection<AppRequestRecord>, request: AppRequestRecord): Promise<void> {
  const same = sameOpen(request)
  if (!(await col.findOne(same, { projection: { _id: 1 } }))) {
    try {
      await col.insertOne({ ...request })
      return
    } catch (err) {
      if ((err as { code?: number }).code !== DUPLICATE_KEY) throw err
    }
  }
  for (const asker of request.askers) {
    if (await col.findOne({ ...same, "askers.channelId": asker.channelId } as Filter<AppRequestRecord>)) continue
    await col.updateOne({ ...same, "askers.channelId": { $ne: asker.channelId } } as Filter<AppRequestRecord>, {
      $push: { askers: asker },
      $set: { updatedAt: new Date(), ...(request.onlyAppId ? { onlyAppId: request.onlyAppId } : {}) },
    })
  }
}

async function stored(col: Collection<AppRequestRecord>, request: AppRequestRecord): Promise<boolean> {
  const there = await col.find(sameOpen(request)).toArray()
  const channels = new Set(there.flatMap((r) => r.askers.map((a) => a.channelId)))
  return request.askers.every((a) => channels.has(a.channelId))
}

/**
 * The connections that agents had asked for and nobody had done become requests
 * of an app, and `awaiting_auth` goes away. What has no app or no conversation
 * any more waits for nothing and is not kept.
 *
 * @spec PREQ-REQ-10
 */
const migration: Migration = {
  description: "Turn the pending app connections (awaiting_auth) into requests of an app.",

  async up(db: Db): Promise<void> {
    const waiting = await db.collection("awaiting_auth").find().sort({ registeredAt: 1 }).toArray()
    const requests = new Map<string, AppRequestRecord>()
    let notKept = 0
    let repeated = 0
    for (const { userId, appId, channelId, registeredAt } of waiting) {
      const [app, channel] = await Promise.all([
        db.collection("apps").findOne({ appId }),
        db.collection("channels").findOne({ channelId, status: "active" }),
      ])
      if (!app || !channel || channel.workspaceId !== app.ownerId) {
        notKept++
        continue
      }
      const workspaceId = String(app.ownerId)
      const key = `${userId} ${appId}`
      const known = requests.get(key)
      if (known?.askers.some((a) => a.channelId === channelId)) {
        repeated++
        continue
      }
      const [mca, node] = await Promise.all([
        db.collection("mca_catalog").findOne({ mcaId: app.mcaId }),
        db.collection("todo_nodes").findOne({
          $or: [
            { workspaceId, channelId },
            { workspaceId, reviewChannelId: channelId },
          ],
        }),
      ])
      const at = new Date(registeredAt)
      const request: AppRequestRecord = known ?? {
        workspaceId,
        requestId: newId("areq"),
        userId,
        mcaId: String(app.mcaId),
        appName: String(mca?.name ?? app.name),
        onlyAppId: appId,
        status: "open",
        askers: [],
        step: "connect",
        connects: true,
        pressed: null,
        by: null,
        said: null,
        undelivered: false,
        busyUntil: at,
        createdAt: at,
        updatedAt: at,
        resolvedAt: null,
      }
      const asker: AppRequestAsker = {
        agentId: String(channel.agentId),
        channelId,
        nodeId: node ? String(node.nodeId) : null,
        reason: null,
        asked: newId("areq"),
        at,
        told: false,
      }
      request.askers.push(asker)
      requests.set(key, request)
    }
    const col = db.collection<AppRequestRecord>("app_requests")
    for (const request of requests.values()) await store(col, request)
    const missing: string[] = []
    for (const [key, request] of requests) if (!(await stored(col, request))) missing.push(key)
    if (missing.length)
      throw new Error(
        `[Migration] ${missing.length} of ${requests.size} app requests are not stored as expected (${missing.join(", ")}); awaiting_auth is kept`,
      )
    try {
      await db.collection("awaiting_auth").drop()
    } catch (err) {
      if ((err as { code?: number }).code !== NAMESPACE_NOT_FOUND) throw err
    }
    console.log(
      `[Migration] ${waiting.length} pending connections, ${requests.size} requests, ${repeated} repeated, ${notKept} not kept`,
    )
  },
}

export default migration
