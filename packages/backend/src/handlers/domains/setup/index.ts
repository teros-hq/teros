import { isCloudEdition, NOT_AVAILABLE_IN_EDITION, type WsHandler, type WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import { assertSystemAdminRole, isSystemAdminRole } from '../../../auth/auth-helpers'
import { IdentityService } from '../../../auth/identity-service'
import { UserService } from '../../../auth/user-service'
import { CreateAccountError, createAccountWithPassword } from '../../../services/setup/create-account'
import { SetupError, type SetupService } from '../../../services/setup/setup-service'
import { type CommunityTelemetryService, TelemetryLockedError } from '../../../services/telemetry/telemetry-service'
import { HandlerError, type WsRouter } from '../../../ws-framework/WsRouter'
import { MEMORY_SETUP_ACTIONS, registerMemoryActions } from './memory'

export interface SetupDomainDeps {
  db: Db
  setupService: SetupService
  userService?: UserService | null
  identityService?: Pick<IdentityService, 'getByProvider' | 'createPasswordIdentity'> | null
  /** Community telemetry; absent on cloud. @spec TELEM-REQ-12 */
  telemetry?: () => Pick<CommunityTelemetryService, 'status' | 'setEnabled'> | null
  isCloud?: () => boolean
}

export const SETUP_ACTIONS = [
  'setup.status',
  'setup.test',
  'setup.save',
  'setup.clear',
  'setup.create-account',
  'setup.local-status',
  'setup.local-install',
  'setup.local-cancel',
  'setup.local-remove',
  'setup.telemetry',
  'setup.telemetry-set',
  ...MEMORY_SETUP_ACTIONS,
] as const

interface SettingInput {
  id?: unknown
  values?: unknown
}

function parseInput(data: unknown): { id: string; values: Record<string, string> } {
  const input = (data ?? {}) as SettingInput
  if (typeof input.id !== 'string' || !input.id) throw new HandlerError('INVALID_INPUT', 'id is required')
  const values: Record<string, string> = {}
  if (input.values && typeof input.values === 'object') {
    for (const [k, v] of Object.entries(input.values as Record<string, unknown>)) {
      if (typeof v === 'string') values[k] = v
    }
  }
  return { id: input.id, values }
}

function asHandlerError(err: unknown): never {
  if (err instanceof SetupError || err instanceof CreateAccountError) throw new HandlerError(err.code, err.message)
  throw err
}

function parseLocal(data: unknown): { id: string; variant: string } {
  const input = (data ?? {}) as { id?: unknown; variant?: unknown }
  if (typeof input.id !== 'string' || !input.id) throw new HandlerError('INVALID_INPUT', 'id is required')
  return { id: input.id, variant: typeof input.variant === 'string' ? input.variant : '' }
}

export function register(router: Pick<WsRouter, 'register'>, deps: SetupDomainDeps): void {
  const userService = deps.userService ?? new UserService(deps.db)
  const setup = deps.setupService
  const isCloud = deps.isCloud ?? isCloudEdition
  const selfHostedOnly =
    (action: string, handler: WsHandler<any, any>): WsHandler<any, any> =>
    async (ctx, data) => {
      if (isCloud()) {
        throw new HandlerError(NOT_AVAILABLE_IN_EDITION, `'${action}' is not available on Teros cloud.`)
      }
      return handler(ctx, data)
    }

  const requireAdmin = async (ctx: WsHandlerContext) => {
    const user = await userService.getByUserId(ctx.userId)
    assertSystemAdminRole(user?.role)
  }

  router.register('setup.status', selfHostedOnly('setup.status', async (ctx: WsHandlerContext) => {
    const user = await userService.getByUserId(ctx.userId)
    return setup.status(ctx.userId, isSystemAdminRole(user?.role))
  }))

  router.register('setup.test', selfHostedOnly('setup.test', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    const { id, values } = parseInput(data)
    const user = await userService.getByUserId(ctx.userId)
    return setup.test(id, values, user?.profile?.email).catch(asHandlerError)
  }))

  router.register('setup.save', selfHostedOnly('setup.save', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    const { id, values } = parseInput(data)
    await setup.save(id, values, ctx.userId).catch(asHandlerError)
    return setup.status(ctx.userId, true)
  }))

  router.register('setup.clear', selfHostedOnly('setup.clear', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    const { id } = parseInput(data)
    await setup.clear(id).catch(asHandlerError)
    return setup.status(ctx.userId, true)
  }))

  router.register('setup.local-status', selfHostedOnly('setup.local-status', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    return setup.localServiceStatus(parseLocal(data).id).catch(asHandlerError)
  }))

  router.register('setup.local-install', selfHostedOnly('setup.local-install', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    const { id, variant } = parseLocal(data)
    if (!variant) throw new HandlerError('INVALID_INPUT', 'variant is required')
    return setup.localServiceInstall(id, variant, ctx.userId).catch(asHandlerError)
  }))

  router.register('setup.local-cancel', selfHostedOnly('setup.local-cancel', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    return setup.localServiceCancel(parseLocal(data).id).catch(asHandlerError)
  }))

  router.register('setup.local-remove', selfHostedOnly('setup.local-remove', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    const freed = await setup.localServiceRemove(parseLocal(data).id).catch(asHandlerError)
    return { ...freed, status: await setup.status(ctx.userId, true) }
  }))

  registerMemoryActions((action, handler) => router.register(action, selfHostedOnly(action, handler)), requireAdmin, {
    db: deps.db,
    setupService: setup,
  })

  const telemetryOrThrow = () => {
    const telemetry = deps.telemetry?.() ?? null
    if (!telemetry) throw new HandlerError(NOT_AVAILABLE_IN_EDITION, 'Telemetry is not available on this install.')
    return telemetry
  }

  // @spec TELEM-REQ-12
  router.register('setup.telemetry', selfHostedOnly('setup.telemetry', async (ctx: WsHandlerContext) => {
    await requireAdmin(ctx)
    return telemetryOrThrow().status()
  }))

  // @spec TELEM-REQ-2 TELEM-REQ-12
  router.register('setup.telemetry-set', selfHostedOnly('setup.telemetry-set', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    const enabled = (data as { enabled?: unknown } | null)?.enabled
    if (typeof enabled !== 'boolean') throw new HandlerError('INVALID_INPUT', 'enabled must be true or false')
    return telemetryOrThrow()
      .setEnabled(enabled)
      .catch((err) => {
        if (err instanceof TelemetryLockedError) throw new HandlerError('NOT_EDITABLE', err.message)
        throw err
      })
  }))

  router.register('setup.create-account', selfHostedOnly('setup.create-account', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    return createAccountWithPassword(
      {
        userService,
        identityService: deps.identityService ?? new IdentityService(deps.db),
      },
      data,
    ).catch(asHandlerError)
  }))
}
