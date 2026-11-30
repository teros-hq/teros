import type { WsHandlerContext } from "@teros/shared"
import type { Db } from "mongodb"
import type { UserService } from "../../../auth/user-service"
import { HandlerError } from "../../../ws-framework/WsRouter"
import { loadUserListBilling } from "./_user-usage"

interface ListUsersData {
  search?: string
  status?: string
  role?: string
  page?: number
  pageSize?: number
}

const DEFAULT_PAGE_SIZE = 50
const MAX_PAGE_SIZE = 100

export function createListUsersHandler(userService: UserService, db: Db) {
  return async function listUsers(ctx: WsHandlerContext, rawData: unknown) {
    const user = await userService.getByUserId(ctx.userId)
    if (user?.role !== "admin" && user?.role !== "super") {
      throw new HandlerError("FORBIDDEN", "Admin privileges required")
    }

    const data = (rawData ?? {}) as ListUsersData
    const pageSize = Math.min(
      Math.max(1, Math.floor(data.pageSize ?? DEFAULT_PAGE_SIZE)),
      MAX_PAGE_SIZE,
    )
    const page = Math.max(0, Math.floor(data.page ?? 0))
    const search = typeof data.search === "string" ? data.search : undefined
    const status = data.status as any
    const role = data.role as any
    const scope = { search, status, role }

    const listBilling = await loadUserListBilling(db, data, new Date())

    const [{ users, total }, baseSummary, billingCounts] = await Promise.all([
      userService.listUsers({ ...scope, limit: pageSize, skip: page * pageSize, ...listBilling.constraint }),
      userService.getUserSummary(scope),
      listBilling.summaryCounts(userService, scope),
    ])
    const summary = { ...baseSummary, ...billingCounts }

    const ids = users.map((u) => u.userId)

    // 7-day window (YYYY-MM-DD strings) computed once for the whole page.
    const today = new Date()
    const last7Days: string[] = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today)
      d.setDate(d.getDate() - i)
      last7Days.push(d.toISOString().slice(0, 10))
    }
    const since = last7Days[0] + "T00:00:00.000Z"

    // Batched enrichment — one query per concern over the whole page, keyed by userId.
    const [appsAgg, channelsAgg, activityAgg, providersRaw] = await Promise.all([
      ids.length
        ? db
            .collection("apps")
            .aggregate([
              { $match: { ownerId: { $in: ids } } },
              { $group: { _id: "$ownerId", count: { $sum: 1 } } },
            ])
            .toArray()
        : [],
      ids.length
        ? db
            .collection("channels")
            .aggregate([
              { $match: { userId: { $in: ids } } },
              { $group: { _id: "$userId", count: { $sum: 1 } } },
            ])
            .toArray()
        : [],
      ids.length
        ? db
            .collection("channel_messages")
            .aggregate([
              { $match: { userId: { $in: ids }, role: "user", timestamp: { $gte: since } } },
              {
                $group: {
                  _id: { userId: "$userId", day: { $substr: ["$timestamp", 0, 10] } },
                  count: { $sum: 1 },
                },
              },
            ])
            .toArray()
        : [],
      ids.length
        ? db
            .collection("user_providers")
            .find(
              { userId: { $in: ids } },
              { projection: { _id: 0, userId: 1, providerType: 1, displayName: 1, status: 1 } },
            )
            .toArray()
        : [],
    ])

    const billingRow = await listBilling.rowsFor(ids)

    // Index everything by userId for O(1) assembly.
    const appsByUser = new Map(appsAgg.map((r: any) => [r._id as string, r.count as number]))
    const channelsByUser = new Map(
      channelsAgg.map((r: any) => [r._id as string, r.count as number]),
    )
    const providersByUser = new Map<
      string,
      Array<{ providerType: string; displayName: string; status: string }>
    >()
    for (const p of providersRaw as any[]) {
      const list = providersByUser.get(p.userId) ?? []
      list.push({ providerType: p.providerType, displayName: p.displayName, status: p.status })
      providersByUser.set(p.userId, list)
    }
    const activityByUser = new Map<string, Map<string, number>>()
    for (const r of activityAgg as any[]) {
      const uid = r._id.userId as string
      const day = r._id.day as string
      const m = activityByUser.get(uid) ?? new Map<string, number>()
      m.set(day, r.count as number)
      activityByUser.set(uid, m)
    }

    const enrichedUsers = users.map((u) => {
      const dayCounts = activityByUser.get(u.userId)
      const activity = last7Days.map((date) => ({ date, count: dayCounts?.get(date) ?? 0 }))

      return {
        userId: u.userId,
        profile: u.profile,
        role: u.role,
        status: u.status,
        badges: u.badges ?? [],
        emailVerified: u.emailVerified,
        accessGranted: u.accessGranted ?? false,
        lastLoginAt: u.lastLoginAt?.toISOString(),
        createdAt: u.createdAt.toISOString(),
        updatedAt: u.updatedAt.toISOString(),
        providers: providersByUser.get(u.userId) ?? [],
        stats: {
          apps: appsByUser.get(u.userId) ?? 0,
          channels: channelsByUser.get(u.userId) ?? 0,
        },
        activity,
        ...billingRow(u.userId),
      }
    })

    return {
      users: enrichedUsers,
      total,
      page,
      pageSize,
      summary,
    }
  }
}
