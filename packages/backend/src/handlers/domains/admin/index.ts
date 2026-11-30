/**
 * Admin domain — registers all admin handlers with the router
 *
 * Actions:
 *   admin.list-users          → Paginated/searchable list of users (admin only)
 *   admin.get-user            → Get detailed user info (admin only)
 *   admin.get-user-detail     → Expensive per-user enrichment for expanded card (admin only)
 *   admin.update-user-role    → Update a user's role (super only, step-up required)
 *   admin.update-user-status  → Update a user's status (admin only, step-up required)
 *   admin.grant-access        → Grant platform access to a user (admin only, step-up required)
 *   admin.verify-step-up      → Re-authenticate for sensitive operations (admin/super, Req 2.4.1)
 *   admin.impersonate         → Start impersonating a user (super only, step-up required)
 *   admin.stop-impersonation  → Stop impersonating and restore admin session (super only)
 */

import type { WsRouter } from '../../../ws-framework/WsRouter'
import type { Db } from 'mongodb'
import { UserService } from '../../../auth/user-service'
import { IdentityService } from '../../../auth/identity-service'
import { SessionService } from '../../../auth/session-service'
import { MFAService } from '../../../auth/mfa-service'

import { createListUsersHandler } from './list-users'
import { createGetUserHandler } from './get-user'
import { createGetUserDetailHandler } from './get-user-detail'
import { createUpdateUserRoleHandler } from './update-user-role'
import { createUpdateUserStatusHandler } from './update-user-status'
import { createGrantAccessHandler } from './grant-access'
import { createImpersonateHandler, createStopImpersonationHandler } from './impersonate'
import { createVerifyStepUpHandler } from './verify-step-up'
import {
  createListTerosProviderConfigsHandler,
  createCreateTerosProviderConfigHandler,
  createUpdateTerosProviderConfigHandler,
  createDeleteTerosProviderConfigHandler,
} from './teros-provider-configs'
import { createTerosUpstreamsHandler, createTestTerosSizeHandler } from './teros-upstreams'
import { withCloudOnlyGate } from '../edition-gate'
import { type BillingAdminDeps, registerBillingAdmin } from './billing-admin'

export interface AdminDomainDeps {
  db: Db
  userService?: UserService | null
  identityService?: IdentityService | null
  sessionService?: SessionService | null
  mfaService?: MFAService | null
  stripePaymentService?: BillingAdminDeps['stripePaymentService']
  pubSubService?: BillingAdminDeps['pubSubService']
}

export function register(baseRouter: WsRouter, deps: AdminDomainDeps): void {
  const router = withCloudOnlyGate(baseRouter)
  const { db } = deps
  const userService = deps.userService ?? new UserService(db)
  const identityService = deps.identityService ?? new IdentityService(db)
  const sessionService = deps.sessionService ?? new SessionService(db)
  const mfaService = deps.mfaService ?? new MFAService(db)

  // User management (admin/super only)
  router.register('admin.list-users', createListUsersHandler(userService, db))
  router.register('admin.get-user', createGetUserHandler(userService, db))
  router.register('admin.get-user-detail', createGetUserDetailHandler(userService, db))
  router.register('admin.update-user-role', createUpdateUserRoleHandler(userService, sessionService))
  router.register('admin.update-user-status', createUpdateUserStatusHandler(userService, sessionService))
  router.register('admin.grant-access', createGrantAccessHandler(userService, sessionService))

  // Step-up authentication (Req 2.4.1) — re-verify identity before sensitive ops
  router.register(
    'admin.verify-step-up',
    createVerifyStepUpHandler(userService, identityService, sessionService, mfaService),
  )

  registerBillingAdmin(router, { db, userService, stripePaymentService: deps.stripePaymentService, pubSubService: deps.pubSubService })

  // Teros provider config management (admin only)
  router.register(
    'admin.list-teros-provider-configs',
    createListTerosProviderConfigsHandler(userService, db),
  )
  router.register(
    'admin.create-teros-provider-config',
    createCreateTerosProviderConfigHandler(userService, db),
  )
  router.register(
    'admin.update-teros-provider-config',
    createUpdateTerosProviderConfigHandler(userService, db),
  )
  router.register(
    'admin.delete-teros-provider-config',
    createDeleteTerosProviderConfigHandler(userService, db),
  )
  // Teros upstreams + per-size test (TPROV-REQ-10/11)
  router.register('admin.teros-upstreams', createTerosUpstreamsHandler(userService))
  router.register('admin.test-teros-size', createTestTerosSizeHandler(userService, db))

  // Impersonation (super only)
  router.register(
    'admin.impersonate',
    createImpersonateHandler(userService, identityService, sessionService),
  )
  router.register(
    'admin.stop-impersonation',
    createStopImpersonationHandler(userService, sessionService),
  )
}
