/**
 * provider.start-oauth — Start OAuth flow for a provider.
 *
 * No subscription OAuth flow remains. Claude Pro/Max (PCRED-REQ-4) and
 * ChatGPT Codex (PCRED-REQ-7) both answer that they were removed.
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import { isRemovedProviderType, removedProviderMessage, type WsHandlerContext } from '@teros/shared'

interface StartOAuthData {
  providerType: string
}

/** @spec PCRED-REQ-4 @spec PCRED-REQ-7 */
export function createStartOAuthHandler() {
  return async function startOAuth(_ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as StartOAuthData
    const { providerType } = data

    if (isRemovedProviderType(providerType)) {
      throw new HandlerError('PROVIDER_REMOVED', removedProviderMessage(providerType))
    }

    throw new HandlerError(
      'INVALID_PROVIDER',
      `OAuth not supported for provider type: ${providerType}`,
    )
  }
}
