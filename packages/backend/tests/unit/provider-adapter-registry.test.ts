import { describe, expect, it } from 'bun:test';
import { getProviderAdapterRegistry } from '@teros/core';
import { ensureProviderTurnRuntime, terosCacheKey } from '../../src/services/provider-turn-runtime';

describe('provider turn runtime', () => {
  it('[PREG-AC-3] the Teros cache key is provider, size, config id and version, and a missing config throws', () => {
    ensureProviderTurnRuntime();
    const registry = getProviderAdapterRegistry();
    const input = {
      providerId: 'prov_1',
      modelString: 'accounts/fireworks/models/kimi',
      modelId: 'teros-m',
      compatibleTemperature: 0.2,
      reasoningEffort: 'low',
      terosRouting: { id: 'cfg', version: '7' },
    };
    expect(terosCacheKey(input)).toBe('prov_1:teros-m:cfg@7');
    expect(registry.cacheKeyFor('teros', input)).toBe('prov_1:teros-m:cfg@7');
    expect(registry.hasTurnClient('teros')).toBe(true);
    expect(registry.hasTurnClient('anthropic')).toBe(false);
    expect(() =>
      registry.cacheKeyFor('teros', { providerId: 'prov_1', modelString: 'm', modelId: 'teros-l' }),
    ).toThrow('Teros provider config missing for a teros turn (TPROV-REQ-4)');
  });
});
