/**
 * provider.complete-oauth — Complete an OAuth flow.
 *
 * No subscription OAuth flow remains. A session left over from Claude
 * (PCRED-REQ-4) or ChatGPT Codex (PCRED-REQ-7) is dropped and rejected.
 * Nothing else is exchanged or stored.
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import { isRemovedProviderType, removedProviderMessage, type WsHandlerContext } from '@teros/shared'
import type { ProviderService } from '../../../services/provider-service'
import { oauthSessions } from './oauth-sessions'

interface CompleteOAuthData {
  verifier: string
  callbackUrl?: string
}

/** @spec PCRED-REQ-4 @spec PCRED-REQ-7 */
export function createCompleteOAuthHandler(_providerService: ProviderService) {
  return async function completeOAuth(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as CompleteOAuthData
    const { verifier } = data

    if (!verifier) {
      throw new HandlerError('INVALID_INPUT', 'verifier is required')
    }

    const session = oauthSessions.get(verifier)
    if (!session) {
      throw new HandlerError(
        'INVALID_VERIFIER',
        'Invalid or expired session. Please start the OAuth flow again.',
      )
    }

    if (session.userId !== ctx.userId) {
      throw new HandlerError('UNAUTHORIZED', 'OAuth session does not belong to this user')
    }

    oauthSessions.delete(verifier)
    if (isRemovedProviderType(session.providerType)) {
      throw new HandlerError('PROVIDER_REMOVED', removedProviderMessage(session.providerType))
    }

    throw new HandlerError('INVALID_PROVIDER', `Unknown provider type: ${session.providerType}`)
  }
}
