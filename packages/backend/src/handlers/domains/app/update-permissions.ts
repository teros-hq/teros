/**
 * app.update-permissions — Update all permissions for an app (deprecated, kept for compat)
 *
 * @deprecated Use app.update-tool-permission or app.set-all-tool-permissions instead
 * @spec TPV-REQ-1
 */

import type { WsHandlerContext } from '@teros/shared'
import type { McaManager } from '../../../services/mca-manager'
import type { McaService } from '../../../services/mca-service'
import type { WorkspaceService } from '../../../services/workspace-service'
import type { AppToolPermissions, ToolPermission } from '../../../types/database'
import { isToolPermission, isValidToolPermissionsMap } from '../../../types/permissions'
import { HandlerError } from '../../../ws-framework/WsRouter'
import { buildAppPermissionsView } from './_permissions-view'

interface UpdatePermissionsData {
  appId: string
  permissions: {
    defaultPermission: ToolPermission
    tools?: Record<string, ToolPermission>
  }
}

/**
 * Handler for `app.update-permissions`: replaces an app's default and per-tool
 * permissions after checking every value.
 *
 * @spec TPV-REQ-1
 */
export function createUpdatePermissionsHandler(
  mcaService: McaService,
  mcaManager: McaManager | null,
  workspaceService?: WorkspaceService,
) {
  return async function updatePermissions(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as UpdatePermissionsData
    const { appId, permissions: rawPermissions } = data

    if (!appId || !rawPermissions) {
      throw new HandlerError('MISSING_PARAMS', 'appId and permissions are required')
    }
    if (!isToolPermission(rawPermissions.defaultPermission)) {
      throw new HandlerError('INVALID_PERMISSIONS', 'Invalid defaultPermission')
    }
    // TPV-REQ-1: an unknown per-tool value would be stored and then run the
    // tool, since the gate only stops 'forbid' and 'ask'.
    if (!isValidToolPermissionsMap(rawPermissions.tools)) {
      throw new HandlerError('INVALID_PERMISSIONS', 'Every tool permission must be allow, ask or forbid')
    }

    const permissions: AppToolPermissions = {
      defaultPermission: rawPermissions.defaultPermission,
      tools: rawPermissions.tools || {},
    }

    const app = await mcaService.getApp(appId)
    if (!app) {
      throw new HandlerError('APP_NOT_FOUND', 'App not found')
    }

    if (!(await mcaService.canManageApp(app, ctx.userId))) {
      throw new HandlerError(
        'ACCESS_DENIED',
        'Access denied - you need admin access to modify permissions',
      )
    }

    const updated = await mcaService.updateAppPermissions(appId, permissions)
    if (!updated) {
      throw new HandlerError('UPDATE_FAILED', 'Failed to update permissions')
    }

    const mca = await mcaService.getMcaFromCatalog(app.mcaId)
    const { summary } = await buildAppPermissionsView(mcaManager, updated, appId, mca?.tools || [])

    console.log(`[app.update-permissions] Updated permissions for ${appId}`)

    return { success: true, appId, permissions: updated.permissions, summary }
  }
}
