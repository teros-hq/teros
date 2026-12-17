/**
 * app.list-ui-windows — the windows the Agent Apps of a workspace put in the
 * Launcher (`launcher: true` in their manifest's `ui.windows`).
 *
 * @spec AAUI-REQ-2
 */

import type { WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import { HandlerError } from '../../../ws-framework/WsRouter'
import type { McaManager } from '../../../services/mca-manager'
import type { McaService } from '../../../services/mca-service'
import type { WorkspaceService } from '../../../services/workspace-service'
import { appUiSource } from './get-ui'

export interface LauncherUiWindow {
  appId: string
  appName: string
  window: string
  title: string
  description?: string
  icon?: string
}

interface ManifestWindow {
  name?: unknown
  title?: unknown
  description?: unknown
  icon?: unknown
  launcher?: unknown
}

/** The launcher windows of one manifest `ui` section. */
export function launcherWindows(
  app: { appId: string; name: string },
  ui: Record<string, unknown> | null,
): LauncherUiWindow[] {
  const windows = Array.isArray(ui?.windows) ? (ui.windows as ManifestWindow[]) : []
  return windows
    .filter((w) => w.launcher === true && typeof w.name === 'string')
    .map((w) => ({
      appId: app.appId,
      appName: app.name,
      window: w.name as string,
      title: typeof w.title === 'string' ? w.title : (w.name as string),
      ...(typeof w.description === 'string' ? { description: w.description } : {}),
      ...(typeof w.icon === 'string' ? { icon: w.icon } : {}),
    }))
}

/** @spec AAUI-REQ-2 */
export function createListUiWindowsHandler(
  db: Db,
  mcaService: McaService,
  mcaManager: McaManager | null,
  workspaceService?: WorkspaceService,
) {
  return async function listUiWindows(ctx: WsHandlerContext, rawData: unknown) {
    const { workspaceId } = (rawData ?? {}) as { workspaceId?: string }
    if (!workspaceId) throw new HandlerError('MISSING_WORKSPACE_ID', 'workspaceId is required')
    const source = appUiSource(mcaManager)
    if (!source) return { windows: [] }
    const allowed = workspaceService ? await workspaceService.canAccess(workspaceId, ctx.userId) : false
    if (!allowed) throw new HandlerError('ACCESS_DENIED', `You don't have access to workspace ${workspaceId}`)

    const apps = await db
      .collection('apps')
      .find({ ownerId: workspaceId, mcaId: { $not: /^mca\.teros\./ } })
      .toArray()
    const windows = await Promise.all(
      apps.map(async (doc) => {
        const app = await mcaService.getApp(doc.appId as string)
        if (!app || !mcaService.isAppVisibleTo(app, ctx.userId)) return []
        try {
          const ui = await source.getAppUiManifest(app.appId, ctx.userId)
          return launcherWindows({ appId: app.appId, name: app.name ?? app.mcaId }, ui)
        } catch {
          // A Station that does not answer leaves its apps out of the Launcher.
          return []
        }
      }),
    )
    return { windows: windows.flat() }
  }
}
