/**
 * app.update-mca — Update MCA availability settings (admin)
 */

import type { Db } from 'mongodb'
import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import { requireSystemAdmin } from '../../../auth/auth-helpers'
import { type McaService, TASKS_APP_REQUIRED } from '../../../services/mca-service'
import { catalogDependentsOf, dependentsMessage } from '../../../services/app-dependencies'

interface UpdateMcaData {
  mcpId: string
  updates: Record<string, unknown>
  force?: boolean
}

export function createUpdateMcaHandler(mcaService: McaService, db: Db) {
  return async function updateMca(ctx: WsHandlerContext, rawData: unknown) {
    // Admin-only: MCA availability is global catalog state (TER-513).
    await requireSystemAdmin(db, ctx.userId)

    const data = rawData as UpdateMcaData
    const { mcpId, updates } = data

    if (!mcpId) {
      throw new HandlerError('INVALID_REQUEST', 'mcpId is required')
    }

    if (updates?.enabled === false && data.force !== true) {
      const dependents = await catalogDependentsOf(db, mcpId)
      if (dependents.length > 0) {
        throw new HandlerError('HAS_DEPENDENTS', dependentsMessage(mcpId, dependents))
      }
    }

    let updatedMca: Awaited<ReturnType<McaService['updateMcaAvailability']>>
    try {
      updatedMca = await mcaService.updateMcaAvailability(mcpId, updates)
    } catch (e) {
      if (e instanceof Error && e.message === TASKS_APP_REQUIRED) {
        // UTT-REQ-25: the Tasks app is part of every workspace.
        throw new HandlerError(TASKS_APP_REQUIRED, 'The Tasks app cannot be disabled')
      }
      throw e
    }
    if (!updatedMca) {
      throw new HandlerError('MCA_NOT_FOUND', `MCA ${mcpId} not found`)
    }

    console.log(`✅ Updated MCA ${mcpId} availability`)

    return {
      mca: {
        mcaId: updatedMca.mcaId,
        name: updatedMca.name,
        description: updatedMca.description,
        icon: updatedMca.icon,
        color: updatedMca.color,
        category: updatedMca.category,
        tools: updatedMca.tools,
        status: updatedMca.status,
        availability: {
          enabled: updatedMca.availability?.enabled ?? true,
          multi: updatedMca.availability?.multi ?? false,
          system: updatedMca.availability?.system ?? false,
          hidden: updatedMca.availability?.hidden ?? false,
          role: updatedMca.availability?.role ?? 'user',
        },
        systemSecrets: updatedMca.systemSecrets || [],
        userSecrets: updatedMca.userSecrets || [],
        auth: updatedMca.auth,
      },
    }
  }
}
