/**
 * Teros turn client and cache key, registered on the provider adapter registry.
 *
 * The size router, failover, and lane wrapper stay here. The client manager
 * asks the registry and does not branch on `teros`.
 *
 * @spec PREG-REQ-4
 * @spec PREG-REQ-6
 */

import { getProviderAdapterRegistry, type ILLMClient, type ProviderCacheInput, type ProviderTurnInput } from '@teros/core';
import { sizeForLegacyModelId, TEROS_LANES, type TerosLane, type TerosSizesConfig } from '../models/providers/teros';
import { secrets } from '../secrets/secrets-manager';
import { TerosFallbackClient } from './teros-fallback-client';
import { TerosLaneClient, TerosRouterClient } from './teros-router-client';
import { resolveTerosFailoverRoute } from './teros-upstream';

let installed = false;

/** @spec PREG-REQ-6 */
export function terosCacheKey(input: ProviderCacheInput): string {
  const teros = input.terosRouting;
  if (!teros) throw new Error('Teros provider config missing for a teros turn (TPROV-REQ-4)');
  const size = sizeForLegacyModelId(input.modelId ?? '');
  // TLANE-REQ-8: the lane is per request, so the cache key does not carry it.
  return `${input.providerId}:teros-${size}:${teros.id}@${teros.version}`;
}

/** @spec PREG-REQ-4 */
export async function buildTerosTurnClient(input: ProviderTurnInput): Promise<ILLMClient> {
  const teros = input.terosRouting;
  if (!teros) throw new Error('Teros provider config missing for a teros turn (TPROV-REQ-4)');
  const routing = teros.routing as TerosSizesConfig;
  const size = sizeForLegacyModelId(input.modelId);
  const primary = new TerosRouterClient({ size, config: routing, secrets, maxTokens: input.maxTokens });
  const { failover } = routing;
  const secondary =
    failover.mode === 'off'
      ? null
      : new TerosRouterClient({
          size,
          config: routing,
          secrets,
          maxTokens: input.maxTokens,
          leg: 'failover',
          resolveRoute: (s, lane) => resolveTerosFailoverRoute({ size: s, lane, config: routing, secrets }),
        });
  // TLANE-REQ-7: the config's one failover applies to both lanes; each
  // lane is wrapped only when the failover upstream offers its family.
  const byLane = {} as Record<TerosLane, ILLMClient>;
  for (const lane of TEROS_LANES) {
    const primaryUpstream = routing.sizes[size][lane].upstream;
    const failoverRoute = secondary ? resolveTerosFailoverRoute({ size, lane, config: routing, secrets }) : null;
    if (secondary && failoverRoute) {
      byLane[lane] = new TerosFallbackClient(primary, secondary, failover.mode, {
        primary: primaryUpstream,
        secondary: failover.upstream,
      });
    } else {
      byLane[lane] = primary;
    }
    console.log(
      `[LLMClientManager] Teros size ${size.toUpperCase()} ${lane} → ${primaryUpstream}; failover ${failover.mode}` +
        (failover.mode === 'off' ? '' : failoverRoute ? ` → ${failover.upstream}` : ` (no route on ${failover.upstream})`),
    );
  }
  return new TerosLaneClient(byLane, primary);
}

/** @spec PREG-REQ-4 */
export function ensureProviderTurnRuntime(): void {
  if (installed) return;
  installed = true;
  const registry = getProviderAdapterRegistry();
  registry.setCacheKey('teros', terosCacheKey);
  registry.setTurnClient('teros', buildTerosTurnClient);
}
