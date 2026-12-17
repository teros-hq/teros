/**
 * Community Admin App — backend actions (`admin-community.*`).
 *
 * What an admin's agent may do to the install from a conversation: reload, read the
 * apps from disk into the catalogue, report status, and read and change the Setup rows
 * through the same service the Setup window uses. Only on the community edition, only
 * for system admins, and never with a secret value in the arguments.
 *
 * @spec CADM-REQ-1 CADM-REQ-2 CADM-REQ-3 CADM-REQ-4 CADM-REQ-5 CADM-REQ-6
 */
import {
  isCloudEdition,
  NOT_AVAILABLE_IN_EDITION,
  type SetupStatus,
  type TerosEdition,
  type WsHandler,
  type WsHandlerContext,
} from "@teros/shared"
import type { Db } from "mongodb"
import { isSystemAdminRole } from "../../../auth/auth-helpers"
import { instanceEnabledMcas } from "../../../lib/instance-enabled-mcas"
import { UserService } from "../../../auth/user-service"
import { scheduleSelfRestart } from "../../../lib/self-restart"
import type { SyncMcasReport } from "../../../scripts/sync-mcas"
import {
  type DevmodeState,
  readDevmodeState,
  recordReloadRequest,
} from "../../../services/devmode/state"
import { SetupError, type SetupService } from "../../../services/setup/setup-service"
import { readTerosVersion } from "../../../services/telemetry/boot"
import {
  type CommunityTelemetryService,
  TelemetryLockedError,
} from "../../../services/telemetry/telemetry-service"
import { HandlerError, type WsRouter } from "../../../ws-framework/WsRouter"
import { type AdminRow, saveProblem, setupRows, toAdminRow } from "./rows"
import { servedCommit } from "./served-commit"

/** @spec CADM-REQ-1 */
export const ADMIN_COMMUNITY_ACTIONS = [
  "admin-community.status",
  "admin-community.reload",
  "admin-community.sync-catalog",
  "admin-community.rows",
  "admin-community.row",
  "admin-community.save-row",
  "admin-community.test-row",
  "admin-community.clear-row",
  "admin-community.local-service",
  "admin-community.set-telemetry",
  "admin-community.show-row-form",
] as const

/** What `admin-community.status` answers. @spec CADM-REQ-4 */
export interface AdminCommunityStatus {
  version: string | null
  commit: string | null
  edition: TerosEdition
  startedAt: string
  uptimeSeconds: number
  developerMode: DevmodeState
}

export interface AdminCommunityDeps {
  db: Db
  setupService: Pick<
    SetupService,
    | "status"
    | "save"
    | "test"
    | "clear"
    | "edition"
    | "localServiceStatus"
    | "localServiceInstall"
    | "localServiceCancel"
    | "localServiceRemove"
  >
  userService?: Pick<UserService, "getByUserId"> | null
  telemetry?: () => Pick<CommunityTelemetryService, "status" | "setEnabled"> | null
  isCloud?: () => boolean
  /** Catalogue sync that reports and skips broken folders (CADM-REQ-3). */
  syncCatalog?: () => Promise<SyncMcasReport | undefined>
  scheduleRestart?: () => { delayMs: number }
  devmode?: () => DevmodeState
  /** Remembers which conversation asked for a reload, for the way-back notice. */
  recordReload?: (channelId: string) => void
  commit?: (devmode: boolean) => string | null
  version?: () => string | null
  startedAt?: Date
  now?: () => Date
}

const PROCESS_STARTED_AT = new Date()

async function defaultSyncCatalog(db: Db): Promise<SyncMcasReport | undefined> {
  const { syncMcas } = await import("../../../scripts/sync-mcas")
  return syncMcas(false, db, { onInvalid: "collect" })
}

function rowId(data: unknown): string {
  const id = (data as { id?: unknown } | null)?.id
  if (typeof id !== "string" || !id) throw new HandlerError("INVALID_INPUT", "id is required")
  return id
}

function asHandlerError(err: unknown): never {
  if (err instanceof SetupError) throw new HandlerError(err.code, err.message)
  throw err
}

/**
 * Cloud, unless this instance enables the app in `TEROS_ENABLE_MCAS`.
 *
 * @spec AASTN-REQ-21
 */
export function cloudWithoutInstanceEnable(enabledHere: ReadonlySet<string> = instanceEnabledMcas()): boolean {
  return isCloudEdition() && !enabledHere.has("mca.teros.admin.community")
}

export function register(router: Pick<WsRouter, "register">, deps: AdminCommunityDeps): void {
  const userService = deps.userService ?? new UserService(deps.db)
  const setup = deps.setupService
  const isCloud = deps.isCloud ?? cloudWithoutInstanceEnable
  const startedAt = deps.startedAt ?? PROCESS_STARTED_AT
  const now = deps.now ?? (() => new Date())
  const devmode = deps.devmode ?? (() => readDevmodeState())
  const commit = deps.commit ?? ((on: boolean) => servedCommit(on))
  const version = deps.version ?? (() => readTerosVersion())
  const syncCatalog = deps.syncCatalog ?? (() => defaultSyncCatalog(deps.db))
  const scheduleRestart = deps.scheduleRestart ?? (() => scheduleSelfRestart())
  const recordReload = deps.recordReload ?? ((channelId: string) => recordReloadRequest(channelId))

  /** Every action: community edition and a system admin, checked before anything else. */
  const guarded =
    (action: string, handler: WsHandler<any, any>): WsHandler<any, any> =>
    async (ctx: WsHandlerContext, data: unknown) => {
      if (isCloud()) {
        throw new HandlerError(
          NOT_AVAILABLE_IN_EDITION,
          `'${action}' is not available on Teros cloud.`,
        )
      }
      const user = await userService.getByUserId(ctx.userId)
      if (!isSystemAdminRole(user?.role)) {
        throw new HandlerError("FORBIDDEN", "Only an admin of this install can do this.")
      }
      return handler(ctx, data)
    }

  const status = (ctx: WsHandlerContext): Promise<SetupStatus> => setup.status(ctx.userId, true)

  const findRow = async (ctx: WsHandlerContext, id: string) => {
    const row = setupRows(await status(ctx)).find((r) => r.id === id)
    if (!row) throw new HandlerError("NOT_FOUND", `There is no Setup row '${id}'.`)
    return row
  }

  const rowAfter = async (ctx: WsHandlerContext, id: string): Promise<AdminRow | null> => {
    const row = setupRows(await status(ctx)).find((r) => r.id === id)
    return row ? toAdminRow(row) : null
  }

  const telemetry = () => deps.telemetry?.() ?? null

  // @spec CADM-REQ-4
  router.register(
    "admin-community.status",
    guarded("admin-community.status", async (): Promise<AdminCommunityStatus> => {
      const state = devmode()
      return {
        version: version(),
        commit: commit(state.enabled),
        edition: setup.edition(),
        startedAt: startedAt.toISOString(),
        uptimeSeconds: Math.max(0, Math.round((now().getTime() - startedAt.getTime()) / 1000)),
        developerMode: state,
      }
    }),
  )

  // @spec CADM-REQ-2
  router.register(
    "admin-community.reload",
    guarded("admin-community.reload", async (ctx) => {
      const state = devmode()
      // @spec DEVM-REQ-9 — the conversation that asked hears about a way back
      const channelId = ctx.actor?.channelId
      if (state.enabled && channelId) recordReload(channelId)
      const { delayMs } = scheduleRestart()
      return {
        restartInSeconds: Math.round(delayMs / 1000),
        commitBefore: commit(state.enabled),
        developerMode: state.enabled,
      }
    }),
  )

  // @spec CADM-REQ-3
  router.register(
    "admin-community.sync-catalog",
    guarded("admin-community.sync-catalog", async () => {
      const report = await syncCatalog()
      if (!report)
        throw new HandlerError("SYNC_FAILED", "The catalogue sync stopped; see the backend log.")
      return report
    }),
  )

  // @spec CADM-REQ-5 CADM-REQ-6
  router.register(
    "admin-community.rows",
    guarded("admin-community.rows", async (ctx: WsHandlerContext) => {
      const t = telemetry()
      return {
        rows: setupRows(await status(ctx)).map(toAdminRow),
        telemetry: t ? await t.status() : null,
      }
    }),
  )

  // @spec CADM-REQ-5 CADM-REQ-6
  router.register(
    "admin-community.row",
    guarded("admin-community.row", async (ctx: WsHandlerContext, data: unknown) =>
      toAdminRow(await findRow(ctx, rowId(data))),
    ),
  )

  // @spec CADM-REQ-5 CADM-REQ-6
  router.register(
    "admin-community.save-row",
    guarded("admin-community.save-row", async (ctx: WsHandlerContext, data: unknown) => {
      const id = rowId(data)
      const raw = (data as { values?: unknown }).values
      const values = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
      const problem = saveProblem(await findRow(ctx, id), values)
      if (problem) throw new HandlerError("INVALID_INPUT", problem)
      const strings: Record<string, string> = {}
      for (const [k, v] of Object.entries(values)) {
        if (typeof v !== "string") throw new HandlerError("INVALID_INPUT", `'${k}' must be text.`)
        strings[k] = v
      }
      await setup.save(id, strings, ctx.userId).catch(asHandlerError)
      return rowAfter(ctx, id)
    }),
  )

  // @spec CADM-REQ-5
  router.register(
    "admin-community.test-row",
    guarded("admin-community.test-row", async (ctx: WsHandlerContext, data: unknown) => {
      const id = rowId(data)
      const row = await findRow(ctx, id)
      const saved: Record<string, string> = {}
      for (const f of row.fields ?? []) if (!f.secret) saved[f.key] = f.value ?? ""
      const user = await userService.getByUserId(ctx.userId)
      return setup.test(id, saved, user?.profile?.email).catch(asHandlerError)
    }),
  )

  // @spec CADM-REQ-5
  router.register(
    "admin-community.clear-row",
    guarded("admin-community.clear-row", async (ctx: WsHandlerContext, data: unknown) => {
      const id = rowId(data)
      await findRow(ctx, id)
      await setup.clear(id).catch(asHandlerError)
      return rowAfter(ctx, id)
    }),
  )

  // @spec CADM-REQ-5
  router.register(
    "admin-community.local-service",
    guarded("admin-community.local-service", async (ctx: WsHandlerContext, data: unknown) => {
      const id = rowId(data)
      await findRow(ctx, id)
      const input = data as { op?: unknown; variant?: unknown }
      const variant = typeof input.variant === "string" ? input.variant : ""
      switch (input.op) {
        case "status":
          return setup.localServiceStatus(id).catch(asHandlerError)
        case "install":
          if (!variant) throw new HandlerError("INVALID_INPUT", "variant is required")
          return setup.localServiceInstall(id, variant, ctx.userId).catch(asHandlerError)
        case "cancel":
          return setup.localServiceCancel(id).catch(asHandlerError)
        case "remove":
          return setup.localServiceRemove(id).catch(asHandlerError)
        default:
          throw new HandlerError("INVALID_INPUT", "op must be status, install, cancel or remove")
      }
    }),
  )

  // @spec CADM-REQ-5
  router.register(
    "admin-community.set-telemetry",
    guarded("admin-community.set-telemetry", async (_ctx: WsHandlerContext, data: unknown) => {
      const enabled = (data as { enabled?: unknown } | null)?.enabled
      if (typeof enabled !== "boolean")
        throw new HandlerError("INVALID_INPUT", "enabled must be true or false")
      const t = telemetry()
      if (!t)
        throw new HandlerError(
          NOT_AVAILABLE_IN_EDITION,
          "Telemetry is not available on this install.",
        )
      return t.setEnabled(enabled).catch((err) => {
        if (err instanceof TelemetryLockedError) throw new HandlerError("NOT_EDITABLE", err.message)
        throw err
      })
    }),
  )

  // @spec CADM-REQ-6
  router.register(
    "admin-community.show-row-form",
    guarded("admin-community.show-row-form", async (ctx: WsHandlerContext, data: unknown) => {
      const row = toAdminRow(await findRow(ctx, rowId(data)))
      if (!row.editable)
        throw new HandlerError("NOT_EDITABLE", "This Setup row cannot be changed from Teros.")
      return row
    }),
  )
}
