import type { Db } from "mongodb"
import { NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import { HandlerError } from "../../../ws-framework/WsRouter"

function notAvailable(_db: Db) {
  return async function feedbackAdminNotAvailable(): Promise<never> {
    throw new HandlerError(NOT_AVAILABLE_IN_EDITION, "This install does not offer feedback triage.")
  }
}

export const createFeedbackListHandler = notAvailable
export const createFeedbackGetHandler = notAvailable
export const createFeedbackUpdateStatusHandler = notAvailable
export const createFeedbackSetPriorityHandler = notAvailable
export const createFeedbackAddUpdateHandler = notAvailable
export const createFeedbackStatsHandler = notAvailable
