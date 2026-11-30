import type { WsHandlerContext } from "@teros/shared"
import { NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import type { Db } from "mongodb"
import { HandlerError } from "../../../ws-framework/WsRouter"

function notAvailable() {
  return async function unavailable(_ctx: WsHandlerContext, _rawData: unknown): Promise<never> {
    throw new HandlerError(NOT_AVAILABLE_IN_EDITION, "Usage views are not available in this edition.")
  }
}

export function createUsageSummaryHandler(_db: Db) {
  return notAvailable()
}

export function createUsageByUserHandler(_db: Db) {
  return notAvailable()
}

export function createUsageByWorkspaceHandler(_db: Db) {
  return notAvailable()
}

export function createUsageByAgentHandler(_db: Db) {
  return notAvailable()
}

export function createUsageByModelHandler(_db: Db) {
  return notAvailable()
}

export function createUsageExpensiveConversationsHandler(_db: Db) {
  return notAvailable()
}

export function createUsageTimelineHandler(_db: Db) {
  return notAvailable()
}
