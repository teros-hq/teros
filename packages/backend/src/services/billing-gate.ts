import { NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import type { Db } from "mongodb"
import { HandlerError } from "../ws-framework/WsRouter.js"

export interface LimitChatError {
  errorType: never
  userMessage: string
  technicalMessage: string
  context: Record<string, any>
}

export function limitErrorChatContent(_error: unknown): LimitChatError | null {
  return null
}

export function limitErrorHttpReply(_error: unknown): { status: number; body: Record<string, unknown> } | null {
  return null
}

export function workspaceLimitHttpReply(_error: unknown): { status: number; body: Record<string, unknown> } | null {
  return null
}

export function workspaceLimitWsError(_error: unknown): { code: string; message: string } | null {
  return null
}

export async function terosModelRefusal(_db: Db, _userId: string): Promise<string | null> {
  return null
}

export function terosNotOnPlanError(): HandlerError {
  return new HandlerError(NOT_AVAILABLE_IN_EDITION, "The Teros provider is not available in this edition.")
}

export async function assertWorkspaceAllowed(_db: Db, _ownerId: string): Promise<void> {}

export async function canUseTerosModel(_db: Db, _userId: string): Promise<boolean> {
  return true
}

export async function assertTerosHoursAvailable(_db: Db, _userId: string): Promise<void> {}

export async function assertAccountNotBlocked(_db: Db, _userId: string): Promise<void> {}

export async function getUserTerosProviderConfig(
  _db: Db,
  _userId: string,
): Promise<{ _id: string; sizes?: any; failover?: any; updatedAt?: unknown } | null> {
  return null
}
