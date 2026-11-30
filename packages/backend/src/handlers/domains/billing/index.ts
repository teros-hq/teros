import { NOT_AVAILABLE_IN_EDITION } from '@teros/shared'
import { HandlerError, type WsRouter } from '../../../ws-framework/WsRouter'

async function notAvailable(): Promise<never> {
  throw new HandlerError(NOT_AVAILABLE_IN_EDITION, 'Plans and payments are not part of this edition.')
}

export function register(router: WsRouter, _deps: unknown): void {
  router.register('billing.create-setup-intent', notAvailable)
  router.register('billing.set-payment-method', notAvailable)
  router.register('billing.complete-setup-intent', notAvailable)
  router.register('billing.set-billing-details', notAvailable)
  router.register('billing.request-access', notAvailable)
  router.register('billing.list-plans', notAvailable)
  router.register('billing.get-subscription', notAvailable)
  router.register('billing.get-invoices', notAvailable)
  router.register('billing.preview-plan-change', notAvailable)
  router.register('billing.change-plan', notAvailable)
  router.register('billing.purchase-boost', notAvailable)
}
