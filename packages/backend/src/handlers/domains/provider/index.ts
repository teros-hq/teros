/**
 * Provider domain — registers all provider handlers with the router
 *
 * Actions:
 *   provider.list           → List all providers for the current user
 *   provider.add            → Add a new provider with credentials
 *   provider.test           → Test connection and discover models
 *   provider.update         → Update provider settings (displayName, priority, status)
 *   provider.delete         → Remove a provider
 *   provider.start-oauth    → Start OAuth flow for a provider
 *   provider.complete-oauth → Complete OAuth flow with callback URL
 *   provider.list-models    → List available LLM models
 */

import type { WsRouter } from '../../../ws-framework/WsRouter'
import type { ProviderService } from '../../../services/provider-service'
import type { ModelService } from '../../../services/model-service'
import type { Db } from 'mongodb'
import type { WsHandler } from '@teros/shared'
import { assertCanManageProviders, instanceEdition } from '../../../services/instance-providers'
import { selfHostedOnlyHandler } from '../edition-gate'

import { createListProvidersHandler } from './list'
import { createAddProviderHandler } from './add'
import { createTestProviderHandler } from './test'
import { createUpdateProviderHandler } from './update'
import { createDeleteProviderHandler } from './delete'
import { createStartOAuthHandler } from './start-oauth'
import { createCompleteOAuthHandler } from './complete-oauth'
import { createListModelsHandler } from './list-models'
import { createDiscoverModelsHandler } from './discover'

export interface ProviderDomainDeps {
  db: Db
  providerService: ProviderService
  modelService?: ModelService | null
}

export function register(router: WsRouter, deps: ProviderDomainDeps): void {
  const { db, providerService } = deps

  const adminOnly =
    (handler: WsHandler<any, any>): WsHandler<any, any> =>
    async (ctx, data) => {
      await assertCanManageProviders(db, ctx.userId)
      return handler(ctx, data)
    }

  router.register('provider.list', createListProvidersHandler(providerService, db))
  router.register('provider.add', adminOnly(createAddProviderHandler(providerService, db)))
  router.register('provider.test', adminOnly(createTestProviderHandler(providerService)))
  router.register('provider.update', adminOnly(createUpdateProviderHandler(db, providerService)))
  router.register('provider.delete', adminOnly(createDeleteProviderHandler(db, providerService)))
  router.register('provider.start-oauth', adminOnly(createStartOAuthHandler()))
  router.register('provider.complete-oauth', adminOnly(createCompleteOAuthHandler(providerService)))
  router.register(
    'provider.discover',
    selfHostedOnlyHandler('provider.discover', adminOnly(createDiscoverModelsHandler(providerService)), () =>
      instanceEdition.isCloud(),
    ),
  )
  router.register('provider.list-models', createListModelsHandler(db, deps.modelService ?? undefined))
}
