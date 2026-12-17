/**
 * app.disconnect-auth — Revoke OAuth credentials for an app
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import { assertAppVisible, assertAppManageable, assertCredentialsChangeable, assertNotReaderOfSharedApp } from './app-visibility'
import { credentialUserOf } from '../../../auth/credential-owner'
import type { AppAuthInfo } from '@teros/core'
import type { WsHandlerContext } from '@teros/shared'
import type { McaService } from '../../../services/mca-service'
import type { McaOAuth } from '../../../auth/mca-oauth'

interface DisconnectAuthData {
  appId: string
}

export function createDisconnectAuthHandler(
  mcaService: McaService,
  mcaOAuth: McaOAuth | null | undefined,
) {
  return async function disconnectAuth(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as DisconnectAuthData
    const { appId } = data

    if (!appId) {
      throw new HandlerError('MISSING_APP_ID', 'appId is required')
    }
    if (!mcaOAuth) {
      throw new HandlerError('AUTH_NOT_CONFIGURED', 'MCA OAuth not configured')
    }

    // MUW-REQ-29: only the installer disconnects an app's credentials, which
    // are stored under them.
    const app = await mcaService.getApp(appId)
    if (!app) {
      throw new HandlerError('APP_NOT_FOUND', `App ${appId} not found`)
    }
    await assertNotReaderOfSharedApp(mcaService, app, ctx.userId)
    await assertAppManageable(mcaService, app, ctx.userId)
    const mca = await mcaService.getMcaFromCatalog(app.mcaId)
    assertCredentialsChangeable(app, ctx.userId)
    const credentialUser = credentialUserOf(app) as string

    await mcaOAuth.disconnect(credentialUser, appId)
    let auth: AppAuthInfo = { status: 'needs_user_auth', authType: 'none' }

    if (mca) {
      auth = await mcaOAuth.getAuthStatus(credentialUser, appId, mca)
    }

    console.log(`✅ Disconnected auth for app ${appId} user ${ctx.userId}`)

    return { appId, success: true, auth }
  }
}
