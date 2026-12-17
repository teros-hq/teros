/**
 * app.list-bindings / app.set-binding / app.remove-binding — which installation
 * fulfils each requirement of an Agent App. Strict: only a person binds, to one
 * named installation, and a broken Binding is reported, never repaired.
 *
 * @spec AASTN-REQ-15
 */

import type { WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import { config } from '../../../config'
import { HandlerError } from '../../../ws-framework/WsRouter'
import {
  AgentAppBindings,
  type AppRequirement,
  type BindableApp,
  type BindingSource,
  type RequirementView,
  targetProblem,
  stationDataDb,
} from '../../../services/agent-apps-bindings'
import type { McaManager } from '../../../services/mca-manager'
import type { McaService } from '../../../services/mca-service'
import type { WorkspaceService } from '../../../services/workspace-service'
import { appForCaller } from './get-ui'

/** The bridge when Teros runs with a Station; `null` with local MCAs only. */
export function bindingSource(mcaManager: McaManager | null): BindingSource | null {
  const candidate = mcaManager as unknown as Partial<BindingSource> | null
  return candidate &&
    typeof candidate.getAppRequirements === 'function' &&
    typeof candidate.stationIdOf === 'function'
    ? (candidate as BindingSource)
    : null
}

const PROBLEM_TEXT = {
  target_missing: 'is not installed',
  target_other_workspace: 'belongs to another workspace',
  target_not_served: 'is not served by the Station',
  target_lacks_tools: 'does not offer the tools this app needs',
} as const

export function createBindingHandlers(
  db: Db,
  mcaService: McaService,
  mcaManager: McaManager | null,
  workspaceService?: WorkspaceService,
  stationDatabase: string | undefined = config.agentApps.stationDatabase,
) {
  const bindings = new AgentAppBindings(stationDataDb(db, stationDatabase))

  async function view(
    app: { appId: string; ownerId: string },
    source: BindingSource,
    requirements: AppRequirement[],
    userId: string,
  ): Promise<RequirementView[]> {
    if (requirements.length === 0) return []
    const stationId = await source.stationIdOf(app.appId)
    const bound = await bindings.of(stationId, app.appId)
    const docs = (await db
      .collection('apps')
      .find({ ownerId: app.ownerId, status: 'active' })
      .toArray()) as unknown as BindableApp[]
    const visible = docs.filter((d) => mcaService.isAppVisibleTo(d as never, userId))
    const target = (d: BindableApp) => ({ appId: d.appId, name: d.name, mcaId: d.mcaId })

    return Promise.all(
      requirements.map(async (requirement) => {
        const suggested = requirement.suggest
          ? ((await mcaService.getMcaFromCatalog(requirement.suggest)) as { name?: string } | null)
          : null
        const named = suggested?.name ? { suggestName: suggested.name } : {}
        const candidates = visible
          .filter((d) => d.appId !== app.appId)
          .filter((d) => targetProblem(requirement, app.ownerId, d, source) === null)
          .map(target)
        const targetAppId = bound.get(requirement.name)
        if (!targetAppId) return { ...requirement, ...named, binding: null, candidates }
        const found = (await mcaService.getApp(targetAppId)) as unknown as BindableApp | null
        const problem = targetProblem(requirement, app.ownerId, found, source)
        // An installation of another workspace is not described to this one.
        const shown = found && found.ownerId === app.ownerId ? target(found) : null
        return { ...requirement, ...named, binding: { targetAppId, target: shown, problem }, candidates }
      }),
    )
  }

  async function requirementsFor(appId: string, userId: string) {
    const source = bindingSource(mcaManager)
    const requirements = source ? await source.getAppRequirements(appId, userId) : null
    return source && requirements ? { source, requirements } : null
  }

  async function manageable(userId: string, appId: string) {
    const app = await appForCaller(mcaService, workspaceService, userId, appId)
    if (!(await mcaService.canManageApp(app, userId))) {
      throw new HandlerError('ACCESS_DENIED', `You can't change the links of app ${appId}`)
    }
    return app
  }

  return {
    async list(ctx: WsHandlerContext, rawData: unknown) {
      const { appId } = (rawData ?? {}) as { appId?: string }
      if (!appId) throw new HandlerError('MISSING_APP_ID', 'appId is required')
      const app = await appForCaller(mcaService, workspaceService, ctx.userId, appId)
      const found = await requirementsFor(appId, ctx.userId)
      return {
        appId,
        canManage: await mcaService.canManageApp(app, ctx.userId),
        requirements: found ? await view(app, found.source, found.requirements, ctx.userId) : [],
      }
    },

    async set(ctx: WsHandlerContext, rawData: unknown) {
      const { appId, requirement: name, targetAppId } = (rawData ?? {}) as {
        appId?: string
        requirement?: string
        targetAppId?: string
      }
      if (!appId || !name || !targetAppId) {
        throw new HandlerError('MISSING_FIELDS', 'appId, requirement and targetAppId are required')
      }
      const app = await manageable(ctx.userId, appId)
      const found = await requirementsFor(appId, ctx.userId)
      const requirement = found?.requirements.find((r) => r.name === name)
      if (!found || !requirement) {
        throw new HandlerError('REQUIREMENT_NOT_FOUND', `App ${appId} requires nothing named '${name}'`)
      }
      if (targetAppId === appId) {
        throw new HandlerError('INVALID_TARGET', 'An app cannot fulfil its own requirement')
      }
      const target = (await mcaService.getApp(targetAppId)) as unknown as BindableApp | null
      const seen = target && mcaService.isAppVisibleTo(target as never, ctx.userId) ? target : null
      const problem = targetProblem(requirement, app.ownerId, seen, found.source)
      if (problem) {
        throw new HandlerError(problem.toUpperCase(), `App ${targetAppId} ${PROBLEM_TEXT[problem]}`)
      }
      await bindings.set(await found.source.stationIdOf(appId), appId, name, targetAppId)
      console.log(`[app.set-binding] ${appId}/${name} -> ${targetAppId} by ${ctx.userId}`)
      return { appId, requirements: await view(app, found.source, found.requirements, ctx.userId) }
    },

    async remove(ctx: WsHandlerContext, rawData: unknown) {
      const { appId, requirement } = (rawData ?? {}) as { appId?: string; requirement?: string }
      if (!appId || !requirement) {
        throw new HandlerError('MISSING_FIELDS', 'appId and requirement are required')
      }
      await manageable(ctx.userId, appId)
      const removed = await bindings.remove(appId, requirement)
      console.log(`[app.remove-binding] ${appId}/${requirement} by ${ctx.userId}`)
      return { appId, removed }
    },
  }
}
