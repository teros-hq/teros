import { NOT_AVAILABLE_IN_EDITION } from '@teros/shared'
import { HandlerError, type WsRouter } from '../../../ws-framework/WsRouter'

export interface BillingAdminDeps {
  stripePaymentService?: null
  pubSubService?: unknown
}

async function notAvailable(): Promise<never> {
  throw new HandlerError(NOT_AVAILABLE_IN_EDITION, 'Plans and payments are not part of this edition.')
}

export function registerBillingAdmin(router: Pick<WsRouter, 'register'>, _deps: unknown): void {
  router.register('admin.update-billing-subscription', notAvailable)
  router.register('admin.list-plans', notAvailable)
  router.register('admin.get-billing-audit', notAvailable)
  router.register('admin.list-access-requests', notAvailable)
  router.register('admin.resolve-access-request', notAvailable)
  router.register('admin.grant-hour-boost', notAvailable)
  router.register('admin.revoke-hour-boost', notAvailable)
  router.register('admin.list-billing-teams', notAvailable)
  router.register('admin.get-team-members', notAvailable)
  router.register('admin.create-billing-team', notAvailable)
  router.register('admin.update-billing-team', notAvailable)
  router.register('admin.delete-billing-team', notAvailable)
}
