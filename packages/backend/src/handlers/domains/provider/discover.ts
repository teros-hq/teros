import type { WsHandlerContext } from '@teros/shared'
import type { ProviderService } from '../../../services/provider-service'
import { HandlerError } from '../../../ws-framework/WsRouter'

interface DiscoverModelsData {
  providerType: string
  baseUrl?: string
  apiKey?: string
  customHeaders?: Record<string, string>
}

export function createDiscoverModelsHandler(providerService: ProviderService) {
  return async function discoverModels(_ctx: WsHandlerContext, rawData: unknown) {
    const data = (rawData ?? {}) as DiscoverModelsData
    if (data.providerType !== 'openai-compatible') {
      throw new HandlerError('UNSUPPORTED_PROVIDER_TYPE', 'Model discovery is only available for openai-compatible providers')
    }
    const baseUrl = typeof data.baseUrl === 'string' ? data.baseUrl.trim() : ''
    if (!baseUrl) throw new HandlerError('INVALID_INPUT', 'baseUrl is required')
    try {
      const catalog = await providerService.discoverOpenAICompatibleCatalog(
        baseUrl,
        data.apiKey?.trim() || undefined,
        data.customHeaders,
        { guardOnCloud: true },
      )
      return { ok: true, models: catalog.models, otherModels: catalog.otherModels }
    } catch (err: any) {
      return { ok: false, models: [], otherModels: [], error: err?.message || 'Model discovery failed' }
    }
  }
}
