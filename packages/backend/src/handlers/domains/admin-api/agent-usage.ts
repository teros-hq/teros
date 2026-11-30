import type { WsHandlerContext } from "@teros/shared"
import { NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import type { Db } from "mongodb"
import { HandlerError } from "../../../ws-framework/WsRouter"
import type { UsageEventBuffer } from "../../../services/usage-event-buffer"
import type { AgentUsageReconciler } from "../../../services/agent-usage-reconciler"
import type { AgentUsageRollupJob } from "../../../services/agent-usage-rollup-job"

export interface AgentUsageHealthDeps {
  buffer: UsageEventBuffer
  reconciler: AgentUsageReconciler
  rollup: AgentUsageRollupJob
}
function notAvailable() {
  return async function unavailable(_ctx: WsHandlerContext, _rawData: unknown): Promise<never> {
    throw new HandlerError(NOT_AVAILABLE_IN_EDITION, "Usage views are not available in this edition.")
  }
}

export function createAgentUsageTokensPerHourHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageListSessionsHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageToolExecutionsListHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageUpstreamErrorsHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageModelHealthHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageModelHealthTimeseriesHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageInFlightHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageSessionDetailHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageListAccessibleEntitiesHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}

export function createAgentUsageHealthHandler(_db: Db, ..._deps: unknown[]) {
  return notAvailable()
}
