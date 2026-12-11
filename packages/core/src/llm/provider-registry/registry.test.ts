import { describe, expect, it } from 'bun:test';
import { PROVIDER_TYPE_IDS } from '@teros/shared';
import { getProviderAdapterRegistry, ProviderAdapterRegistry } from './index';
import type { ProviderAdapter } from './types';

function stub(id: string): ProviderAdapter {
  return {
    id: id as ProviderAdapter['id'],
    requiresStoredSecret: true,
    credentialFields: [],
    discovery: 'catalog',
    acceptsCustomModel: false,
    usesCompatibleTemperature: false,
    buildClient: async () => {
      throw new Error('unused');
    },
    turnConfig: () => {
      throw new Error('unused');
    },
    testPlan: () => ({ kind: 'error', error: 'unused' }),
    cacheKey: (input) => `${input.providerId}:${input.modelString}`,
    models: [],
    catalogOrder: 0,
  };
}

describe('provider adapter registry', () => {
  it('[PREG-AC-1] resolves a registered id, misses an unknown id, and rejects a second register', () => {
    const registry = new ProviderAdapterRegistry();
    const adapter = stub('anthropic');
    registry.register(adapter);
    expect(registry.get('anthropic')).toBe(adapter);
    expect(registry.get('groq')).toBeUndefined();
    expect(() => registry.register(stub('anthropic'))).toThrow(/already registered/);
  });

  it('[PREG-AC-1] every provider id has one builtin adapter', () => {
    const registry = getProviderAdapterRegistry();
    expect(registry.ids()).toEqual([...PROVIDER_TYPE_IDS]);
  });

  it('[PREG-AC-3] cache keys keep temperature only for openai-compatible, then reasoning effort', () => {
    const registry = getProviderAdapterRegistry();
    expect(
      registry.cacheKeyFor('openai-compatible', {
        providerId: 'p',
        modelString: 'm',
        compatibleTemperature: 0.2,
        reasoningEffort: 'low',
      }),
    ).toBe('p:m:t=0.2:r=low');
    expect(
      registry.cacheKeyFor('anthropic', {
        providerId: 'p',
        modelString: 'm',
        compatibleTemperature: 0.2,
        reasoningEffort: 'low',
      }),
    ).toBe('p:m:r=low');
    expect(
      registry.cacheKeyFor('openai', { providerId: 'prov', modelString: 'gpt-4o' }),
    ).toBe('prov:gpt-4o');
  });

  it('[PREG-AC-6] catalog order is catalogOrder, a second attach appends, and a catalog-only source sits in its slot', () => {
    const registry = new ProviderAdapterRegistry();
    registry.register(stub('openai'));
    registry.register(stub('anthropic'));
    registry.attachModels('openai', [{ modelId: 'o1' }], 20);
    registry.attachModels('anthropic', [{ modelId: 'a1' }], 10);
    registry.attachModels('anthropic', [{ modelId: 'a2' }]);
    registry.addCatalogSource({ id: 'groq', catalogOrder: 15, models: [{ modelId: 'g1' }] });
    expect(registry.catalog().map((m) => (m as { modelId: string }).modelId)).toEqual(['a1', 'a2', 'g1', 'o1']);
    expect(() => registry.addCatalogSource({ id: 'groq', catalogOrder: 15, models: [] })).toThrow(/already registered/);
    expect(() => registry.attachModels('missing', [])).toThrow(/No provider adapter/);
  });

  it('[PREG-AC-5] openai-codex-oauth is not registered; Anthropic carries the key and model', () => {
    const registry = getProviderAdapterRegistry();
    expect(registry.get('openai-codex-oauth')).toBeUndefined();
    const anthropic = registry.get('anthropic')!;
    expect(
      anthropic.testPlan({ apiKey: 'sk-ant', modelId: 'claude', modelString: 'claude-sonnet-4-5' }),
    ).toEqual({
      kind: 'factory',
      config: {
        provider: 'anthropic',
        anthropic: { apiKey: 'sk-ant', model: 'claude-sonnet-4-5' },
      },
    });
  });
});
