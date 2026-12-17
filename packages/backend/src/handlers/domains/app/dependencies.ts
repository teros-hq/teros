/**
 * app.plan-install / app.list-dependents: what installing an app brings with
 * it, and which installed apps need an app, so the person sees it first.
 *
 * @spec APPDEP-REQ-3
 * @spec APPDEP-REQ-5
 */

import type { WsHandlerContext } from '@teros/shared'
import { COLLECTIONS, collection } from '../../../db'
import { HandlerError } from '../../../ws-framework/WsRouter'
import { dependencyPorts, dependentsOf, planDependencies } from '../../../services/app-dependencies'
import type { McaService } from '../../../services/mca-service'
import type { WorkspaceService } from '../../../services/workspace-service'
import { withDependencyErrors } from './install'

export function createDependencyHandlers(mcaService: McaService, workspaceService?: WorkspaceService) {
  const db = mcaService['db']

  async function workspaceOf(userId: string, workspaceId: string | undefined): Promise<string> {
    if (workspaceId) {
      if (workspaceService && !(await workspaceService.canAccess(workspaceId, userId))) {
        throw new HandlerError('ACCESS_DENIED', `You can't see workspace ${workspaceId}`)
      }
      return workspaceId
    }
    const user = await collection(db, COLLECTIONS.users).findOne({ userId }, { projection: { privateWorkspaceId: 1 } })
    if (!user?.privateWorkspaceId) throw new HandlerError('NO_WORKSPACE', 'User has no private workspace configured')
    return user.privateWorkspaceId as string
  }

  return {
    async planInstall(ctx: WsHandlerContext, rawData: unknown) {
      const { mcaId, workspaceId } = (rawData ?? {}) as { mcaId?: string; workspaceId?: string }
      if (!mcaId) throw new HandlerError('MISSING_MCA_ID', 'mcaId is required')
      const ws = await workspaceOf(ctx.userId, workspaceId)
      const dependencies = await withDependencyErrors(() =>
        planDependencies(dependencyPorts(db, mcaService), mcaId, ws, ctx.userId),
      )
      return { mcaId, workspaceId: ws, dependencies }
    },

    async listDependents(ctx: WsHandlerContext, rawData: unknown) {
      const { appId } = (rawData ?? {}) as { appId?: string }
      if (!appId) throw new HandlerError('MISSING_APP_ID', 'appId is required')
      const app = await mcaService.getApp(appId)
      if (!app) throw new HandlerError('APP_NOT_FOUND', `App ${appId} not found`)
      if (workspaceService && !(await workspaceService.canAccess(app.ownerId, ctx.userId))) {
        throw new HandlerError('ACCESS_DENIED', `You can't see app ${appId}`)
      }
      return { appId, dependents: await dependentsOf(db, app) }
    },
  }
}
