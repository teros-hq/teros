/**
 * Process-wide provider adapter registry.
 *
 * Server bootstrap calls `fillBuiltinProviderAdapters`. The same function runs
 * on first `get` so a unit test that never boots the server still builds the
 * client the factory used to build.
 *
 * @spec PREG-REQ-4
 */

import { BUILTIN_PROVIDER_ADAPTERS } from './builtin';
import { ProviderAdapterRegistry } from './registry';

export { ProviderAdapterRegistry } from './registry';
export type {
  ProviderAdapter,
  ProviderCacheInput,
  ProviderCatalogSource,
  ProviderCredentialField,
  ProviderTestInput,
  ProviderTestPlan,
  ProviderTurnInput,
} from './types';

const registry = new ProviderAdapterRegistry();
let filled = false;

/** @spec PREG-REQ-4 */
export function fillBuiltinProviderAdapters(): ProviderAdapterRegistry {
  if (!filled) {
    filled = true;
    for (const adapter of BUILTIN_PROVIDER_ADAPTERS) registry.register(adapter);
  }
  return registry;
}

/** @spec PREG-REQ-4 */
export function getProviderAdapterRegistry(): ProviderAdapterRegistry {
  return fillBuiltinProviderAdapters();
}
