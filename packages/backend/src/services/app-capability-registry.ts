/**
 * App capabilities. Dispatch looks a name up here. It does not keep a
 * hand-written map. An Agent App registers the same way an MCA does.
 *
 * The caller binding is `callerId`. Today's MCA adapter stores the mcaId
 * there. `*` means any authenticated caller (the subscriptions capability).
 *
 * @spec APPCAP-REQ-1
 */

import type { AppActionHandler } from './app-action-registry';

export interface AppCapability {
  /** Path segment. `todo/get-node` is capability `todo`, action `get-node`. */
  id: string;
  /**
   * Authenticated caller allowed to invoke the actions.
   * `*` is any authenticated caller. An MCA token's mcaId is the caller id today.
   */
  callerId: string;
  actions: Record<string, AppActionHandler>;
}

export class AppCapabilityRegistry {
  private readonly byId = new Map<string, AppCapability>();

  /** @spec APPCAP-REQ-1 */
  register(capability: AppCapability): void {
    if (this.byId.has(capability.id)) {
      throw new Error(`App capability "${capability.id}" is already registered`);
    }
    this.byId.set(capability.id, capability);
  }

  get(id: string): AppCapability | undefined {
    return this.byId.get(id);
  }
}

const registry = new AppCapabilityRegistry();

/** @spec APPCAP-REQ-1 */
export function registerAppCapability(capability: AppCapability): void {
  registry.register(capability);
}

/** @spec APPCAP-REQ-2 */
export function getAppCapability(id: string): AppCapability | undefined {
  return registry.get(id);
}
