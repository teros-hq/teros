/**
 * Community updates — the actions behind the update notice and Setup > Updates.
 *
 * Every action answers `NOT_AVAILABLE_IN_EDITION` on cloud and `FORBIDDEN` to anyone who is not
 * a system admin, both checked before anything else. No action takes a version, a URL or any
 * argument that reaches the updater: "Update now" installs the `latest` of the last read.
 *
 * @spec UPD-REQ-4 UPD-REQ-10 UPD-REQ-12 UPD-REQ-14 UPD-REQ-17 UPD-REQ-18 UPD-REQ-31 UPD-REQ-38
 * @spec UPD-NFR-2
 */

import {
  isCloudEdition,
  NOT_AVAILABLE_IN_EDITION,
  type WsHandler,
  type WsHandlerContext,
} from "@teros/shared"
import type { Db } from "mongodb"
import { assertSystemAdminRole } from "../../../auth/auth-helpers"
import { UserService } from "../../../auth/user-service"
import { UpdateError, type UpdateService } from "../../../services/updates/update-service"
import { HandlerError, type WsRouter } from "../../../ws-framework/WsRouter"

export interface UpdatesDomainDeps {
  db: Db
  userService?: Pick<UserService, "getByUserId"> | null
  /** The update service; null on cloud. */
  updates: () => Pick<
    UpdateService,
    | "status"
    | "checkNow"
    | "updateNow"
    | "scheduleTonight"
    | "cancelSchedule"
    | "setAuto"
    | "dismiss"
    | "ackResult"
  > | null
  isCloud?: () => boolean
}

export const UPDATES_ACTIONS = [
  "updates.status",
  "updates.check-now",
  "updates.update-now",
  "updates.schedule",
  "updates.cancel-schedule",
  "updates.set-auto",
  "updates.dismiss",
  "updates.ack-result",
] as const

function asHandlerError(err: unknown): never {
  if (err instanceof UpdateError) throw new HandlerError(err.code, err.message)
  throw err
}

export function register(router: Pick<WsRouter, "register">, deps: UpdatesDomainDeps): void {
  const userService = deps.userService ?? new UserService(deps.db)
  const isCloud = deps.isCloud ?? isCloudEdition

  /** Edition first, then the caller's role, then the service. */
  const guarded =
    (
      action: string,
      handler: (ctx: WsHandlerContext, data: unknown) => Promise<unknown>,
    ): WsHandler<unknown, unknown> =>
    async (ctx, data) => {
      if (isCloud())
        throw new HandlerError(
          NOT_AVAILABLE_IN_EDITION,
          `'${action}' is not available on Teros cloud.`,
        )
      const user = await userService.getByUserId(ctx.userId)
      assertSystemAdminRole(user?.role)
      return handler(ctx, data).catch(asHandlerError)
    }

  const service = () => {
    const s = deps.updates()
    if (!s)
      throw new HandlerError(NOT_AVAILABLE_IN_EDITION, "Updates are not available on this install.")
    return s
  }

  const field = (data: unknown, key: string): unknown =>
    data && typeof data === "object" ? (data as Record<string, unknown>)[key] : undefined

  router.register(
    "updates.status",
    guarded("updates.status", async (ctx) => service().status(ctx.userId)),
  )

  router.register(
    "updates.check-now",
    guarded("updates.check-now", async (ctx) => {
      await service().checkNow()
      return service().status(ctx.userId)
    }),
  )

  // No argument is read: the target is the `latest` of the last read (UPD-REQ-17, UPD-NFR-2).
  router.register(
    "updates.update-now",
    guarded("updates.update-now", async (ctx) => {
      await service().updateNow()
      return service().status(ctx.userId)
    }),
  )

  // No argument is read: the version is the `latest` of the last read (UPD-REQ-38).
  router.register(
    "updates.schedule",
    guarded("updates.schedule", async (ctx) => {
      await service().scheduleTonight()
      return service().status(ctx.userId)
    }),
  )

  router.register(
    "updates.cancel-schedule",
    guarded("updates.cancel-schedule", async (ctx) => {
      await service().cancelSchedule()
      return service().status(ctx.userId)
    }),
  )

  router.register(
    "updates.set-auto",
    guarded("updates.set-auto", async (ctx, data) => {
      await service().setAuto(field(data, "enabled"))
      return service().status(ctx.userId)
    }),
  )

  router.register(
    "updates.dismiss",
    guarded("updates.dismiss", async (ctx, data) => {
      await service().dismiss(ctx.userId, field(data, "version") as string)
      return service().status(ctx.userId)
    }),
  )

  router.register(
    "updates.ack-result",
    guarded("updates.ack-result", async (ctx) => {
      await service().ackResult(ctx.userId)
      return service().status(ctx.userId)
    }),
  )
}
