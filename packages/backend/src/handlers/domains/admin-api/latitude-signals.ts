import type { WsHandlerContext } from "@teros/shared"
import type { Db } from "mongodb"
import { requireSystemAdmin } from "../../../auth/auth-helpers"
import type { LatitudeReadClient } from "../../../services/latitude-read-client"

export function createLatitudeSignalsListHandler(db: Db, _readClient?: LatitudeReadClient | null) {
  return async function latitudeSignalsList(ctx: WsHandlerContext, _rawData: unknown) {
    await requireSystemAdmin(db, ctx.userId)
    return { status: "unconfigured" as const, signals: [], nextCursor: null, hasMore: false }
  }
}
