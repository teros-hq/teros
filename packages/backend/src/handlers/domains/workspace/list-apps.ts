/**
 * workspace.list-apps — List apps installed in a workspace
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import type { WorkspaceService } from '../../../services/workspace-service'
import type { McaService } from '../../../services/mca-service'

interface ListWorkspaceAppsData {
  workspaceId: string
}

export function createListWorkspaceAppsHandler(
  workspaceService: WorkspaceService,
  mcaService: McaService,
) {
  return async function listWorkspaceApps(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as ListWorkspaceAppsData

    if (!data.workspaceId) {
      throw new HandlerError('MISSING_WORKSPACE_ID', 'workspaceId is required')
    }

    if (!(await workspaceService.canAccess(data.workspaceId, ctx.userId))) {
      throw new HandlerError('ACCESS_DENIED', 'You do not have access to this workspace')
    }

    // MUW-REQ-13: shared apps plus the caller's own personal apps.
    // AASTN-REQ-20: one row per app, a moved app's replacement is not one.
    const apps = await mcaService.asListedApps(
      (await mcaService.listWorkspaceApps(data.workspaceId)).filter((app) =>
        mcaService.isAppVisibleTo(app, ctx.userId),
      ),
    )

    const appsWithInfo = await Promise.all(
      apps.map(async (app) => {
        const mca = await mcaService.getMcaFromCatalog(app.mcaId)
        return {
          appId: app.appId,
          name: app.name,
          mcaId: app.mcaId,
          mcaName: mca?.name || app.mcaId,
          description: mca?.description || '',
          icon: mca?.icon,
          color: mca?.color,
          // Brand accent colours (TER-538) for the AppWindow hero gradient.
          accentColors: mca?.accentColors ?? [],
          category: mca?.category || 'other',
          status: app.status,
          // MUW-REQ-10/11: scope and owner — both required since migration 20261102_002.
          scope: app.scope,
          installedBy: app.installedBy,
          volumes: app.volumes,
          // App.context — the per-app instructions. Without it the AppWindow
          // can't show or edit saved instructions (it reads app.context), so
          // they'd look empty on every reload even though they drive the prompt.
          context: app.context ?? '',
        }
      }),
    )

    return { workspaceId: data.workspaceId, apps: appsWithInfo }
  }
}
