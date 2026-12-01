import type { MemoryActivateInput, WsHandler, WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import { secrets } from '../../../secrets/secrets-manager'
import { ProviderService, type UserProviderRecord } from '../../../services/provider-service'
import { MemorySetup, type MemoryProviderAccount } from '../../../services/setup/memory-setup'
import type { SetupService } from '../../../services/setup/setup-service'
import { HandlerError } from '../../../ws-framework/WsRouter'

export const MEMORY_SETUP_ACTIONS = [
  'setup.memory-state',
  'setup.memory-pull',
  'setup.memory-pull-cancel',
  'setup.memory-activate',
] as const

export interface MemoryActionsDeps {
  db: Db
  setupService: SetupService
  secretsManager?: { mca<T>(name: string): T | undefined }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function parseActivate(data: unknown): MemoryActivateInput {
  const input = (data ?? {}) as Record<string, unknown>
  if (input.service !== 'ollama' && input.service !== 'openai') {
    throw new HandlerError('INVALID_INPUT', "service must be 'ollama' or 'openai'")
  }
  return {
    service: input.service,
    accountId: text(input.accountId),
    baseUrl: text(input.baseUrl),
    apiKey: text(input.apiKey),
    model: text(input.model),
    qdrantUrl: text(input.qdrantUrl),
    qdrantApiKey: text(input.qdrantApiKey),
  }
}

export function createMemorySetup(deps: MemoryActionsDeps): MemorySetup {
  const providers = new ProviderService(deps.db)
  const toAccount = (p: UserProviderRecord): MemoryProviderAccount => ({
    providerId: p.providerId,
    userId: p.userId,
    providerType: p.providerType,
    displayName: p.displayName,
    status: p.status,
    hasSecrets: !!p.encryptedData,
    config: p.config,
  })
  return new MemorySetup({
    setup: deps.setupService,
    secretsManager: deps.secretsManager ?? secrets,
    accounts: async (userId) => (await providers.listUserProviders(userId)).map(toAccount),
    accountKey: async (account) => (await providers.getProviderSecrets(account.userId, account.providerId))?.apiKey ?? null,
  })
}

export function registerMemoryActions(
  reg: (action: string, handler: WsHandler<any, any>) => void,
  requireAdmin: (ctx: WsHandlerContext) => Promise<void>,
  deps: MemoryActionsDeps,
): void {
  const memory = createMemorySetup(deps)
  const ollamaUrl = (data: unknown) => text((data as { ollamaUrl?: unknown } | null)?.ollamaUrl)

  reg('setup.memory-state', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    return memory.state(ctx.userId, { ollamaUrl: ollamaUrl(data) })
  })

  reg('setup.memory-pull', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    return memory.pull({ ollamaUrl: ollamaUrl(data), model: text((data as { model?: unknown } | null)?.model) })
  })

  reg('setup.memory-pull-cancel', async (ctx: WsHandlerContext) => {
    await requireAdmin(ctx)
    return memory.cancelPull()
  })

  reg('setup.memory-activate', async (ctx: WsHandlerContext, data: unknown) => {
    await requireAdmin(ctx)
    return memory.activate(ctx.userId, parseActivate(data))
  })
}
