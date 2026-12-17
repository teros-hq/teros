/**
 * agent.get-apps — Get apps an agent has access to
 */

import type { Db } from 'mongodb'
import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import { canAccessAgent } from '../../../auth/workspace-access'
import type { McaService } from '../../../services/mca-service'
import { reportedMcaId } from '@teros/shared'

interface GetAppsData {
  agentId: string
  workspaceId?: string
}

/**
 * @spec AGWS-REQ-1
 */
export function createGetAppsHandler(mcaService: McaService, db: Db) {
  return async function getApps(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as GetAppsData
    const { agentId, workspaceId } = data

    if (!(await canAccessAgent(db, ctx.userId, agentId))) {
      throw new HandlerError('FORBIDDEN', 'No access to this agent')
    }

    if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
      throw new HandlerError(
        'MISSING_WORKSPACE_ID',
        'workspaceId is required. Apps are resolved in the channel workspace, not the agent\'s.',
      )
    }

    console.log(`[agent.get-apps] Getting apps for agent: ${agentId}`)

    // MUW-REQ-13: the caller sees shared apps plus their own personal apps.
    const agentApps = await mcaService.getAgentApps(agentId, workspaceId.trim(), { userId: ctx.userId })
    console.log(`[agent.get-apps] Got ${agentApps.apps.length} apps for agent ${agentId}`)

    const apps = await Promise.all(
      agentApps.apps.map(async ({ app, access }) => {
        // AASTN-REQ-20: a moved app's replacement shows as the app people installed.
        const relayOf = (app as { relayOf?: string }).relayOf
        const mca = relayOf ? ((await mcaService.getMcaFromCatalog(reportedMcaId(app.mca.mcaId))) ?? app.mca) : app.mca
        return {
        appId: relayOf ?? app.appId,
        name: app.name,
        mcaId: mca.mcaId,
        description: mca.description,
        icon: mca.icon,
        // App.context — the per-app instructions injected into the agent's
        // system prompt (model-service.buildSystemPrompt). Exposed so the UI
        // can show what's actually steering the agent.
        context: app.context ?? '',
        hasAccess: true,
        grantedAt: access.grantedAt,
        }
      }),
    )

    return { agentId, apps }
  }
}
