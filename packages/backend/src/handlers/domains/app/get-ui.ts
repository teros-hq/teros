/**
 * app.get-ui — the UI an Agent App ships (agentapps IFACE): its manifest `ui`
 * section and the files of its web build, as its Station serves them. The
 * window checks their integrity before mounting them (AAUI-REQ-4).
 *
 * @spec AAUI-REQ-1
 */

import type { WsHandlerContext } from '@teros/shared'
import { HandlerError } from '../../../ws-framework/WsRouter'
import type { McaManager } from '../../../services/mca-manager'
import type { McaService } from '../../../services/mca-service'
import type { WorkspaceService } from '../../../services/workspace-service'
import type { AppUiBundle } from '../../../services/agent-apps'

/** The part of the Agent Apps bridge that reads an app's UI. */
export interface AppUiSource {
  getAppUi(appId: string, userId?: string): Promise<AppUiBundle | null>
  getAppUiManifest(appId: string, userId?: string): Promise<Record<string, unknown> | null>
}

/** The bridge when Teros runs with a Station; `null` with local MCAs only. */
export function appUiSource(mcaManager: McaManager | null): AppUiSource | null {
  const candidate = mcaManager as unknown as Partial<AppUiSource> | null
  return candidate && typeof candidate.getAppUi === 'function' && typeof candidate.getAppUiManifest === 'function'
    ? (candidate as AppUiSource)
    : null
}

/** The app, when the caller may use it: as `app.execute-tool` (MUW-REQ-12/13). */
export async function appForCaller(
  mcaService: McaService,
  workspaceService: WorkspaceService | undefined,
  userId: string,
  appId: string,
) {
  const app = await mcaService.getApp(appId)
  if (!app) throw new HandlerError('APP_NOT_FOUND', `App ${appId} not found`)
  const allowed = workspaceService ? await workspaceService.canAccess(app.ownerId, userId) : false
  if (!allowed || !mcaService.isAppVisibleTo(app, userId)) {
    throw new HandlerError('ACCESS_DENIED', `You don't have access to app ${appId}`)
  }
  return app
}

/** @spec AAUI-REQ-1 */
export function createGetUiHandler(
  mcaService: McaService,
  mcaManager: McaManager | null,
  workspaceService?: WorkspaceService,
) {
  return async function getUi(ctx: WsHandlerContext, rawData: unknown) {
    const { appId } = (rawData ?? {}) as { appId?: string }
    if (!appId) throw new HandlerError('MISSING_APP_ID', 'appId is required')
    const app = await appForCaller(mcaService, workspaceService, ctx.userId, appId)
    const source = appUiSource(mcaManager)
    const bundle = source ? await source.getAppUi(appId, ctx.userId) : null
    return {
      appId,
      mcaId: app.mcaId,
      name: app.name,
      workspaceId: app.ownerId,
      ui: bundle?.ui ?? null,
      files: bundle?.files ?? {},
      icon: bundle?.icon ?? null,
    }
  }
}
