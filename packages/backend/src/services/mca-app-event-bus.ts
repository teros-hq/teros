/**
 * Today's producer of app events: the MCA subscription service.
 * An Agent App bus replaces this adapter. Callers of `AppEventBus` do not change.
 *
 * @spec APPCAP-REQ-4
 */

import type { AppEventBus } from './app-event';
import type { MCAEventSubscriptionService } from './mca-event-subscription-service';

/** @spec APPCAP-REQ-4 */
export function appEventBusFromMca(
  service: Pick<MCAEventSubscriptionService, 'dispatch'>,
): AppEventBus {
  return {
    dispatch: (event) => service.dispatch(event),
  };
}
