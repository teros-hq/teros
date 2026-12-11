/**
 * Maps a provider id to the adapter registered for it.
 * The factory, the client manager, and testProvider ask this. They do not
 * branch on the id.
 *
 * @spec PREG-REQ-4
 * @spec PREG-REQ-5
 */

import type { ILLMClient } from '../ILLMClient';
import type { LLMConfig } from '../LLMClientFactory';
import type {
  ProviderAdapter,
  ProviderCacheInput,
  ProviderCatalogSource,
  ProviderTurnClient,
  ProviderTurnInput,
} from './types';

export class ProviderAdapterRegistry {
  private readonly byId = new Map<string, ProviderAdapter>();
  private readonly cacheKeys = new Map<string, (input: ProviderCacheInput) => string>();
  private readonly turnClients = new Map<string, ProviderTurnClient>();
  private readonly extraCatalog: ProviderCatalogSource[] = [];

  /** @spec PREG-REQ-4 */
  register(adapter: ProviderAdapter): void {
    if (this.byId.has(adapter.id)) {
      throw new Error(`Provider adapter "${adapter.id}" is already registered`);
    }
    this.byId.set(adapter.id, adapter);
  }

  get(id: string): ProviderAdapter | undefined {
    return this.byId.get(id);
  }

  ids(): string[] {
    return [...this.byId.keys()];
  }

  /**
   * Replace the cache key for one id. A second call throws.
   * Used for the Teros turn key, which needs the backend size table.
   */
  setCacheKey(id: string, cacheKey: (input: ProviderCacheInput) => string): void {
    if (this.cacheKeys.has(id)) {
      throw new Error(`Cache key for provider "${id}" is already registered`);
    }
    this.cacheKeys.set(id, cacheKey);
  }

  /**
   * Replace the turn client for one id. A second call throws.
   * Used for the Teros lane client, which is not built by the factory.
   */
  setTurnClient(id: string, turnClient: ProviderTurnClient): void {
    if (this.turnClients.has(id)) {
      throw new Error(`Turn client for provider "${id}" is already registered`);
    }
    this.turnClients.set(id, turnClient);
  }

  hasTurnClient(id: string): boolean {
    return this.turnClients.has(id);
  }

  /** @spec PREG-REQ-6 */
  cacheKeyFor(id: string, input: ProviderCacheInput): string {
    const custom = this.cacheKeys.get(id);
    if (custom) return custom(input);
    const adapter = this.byId.get(id);
    if (!adapter) throw new Error(`Unsupported LLM provider: ${id}`);
    return adapter.cacheKey(input);
  }

  /**
   * Append one model file to an adapter. The first call sets `catalogOrder`.
   * A later call for the same id appends (OpenRouter's extra file).
   *
   * @spec PREG-REQ-7
   */
  attachModels(id: string, models: readonly object[], catalogOrder?: number): void {
    const adapter = this.byId.get(id);
    if (!adapter) throw new Error(`No provider adapter "${id}" to attach a catalog`);
    if (catalogOrder !== undefined) {
      if (adapter.catalogOrder !== 0 && adapter.catalogOrder !== catalogOrder) {
        throw new Error(`Catalog order for "${id}" is already ${adapter.catalogOrder}`);
      }
      adapter.catalogOrder = catalogOrder;
    }
    adapter.models.push(...models);
  }

  /**
   * A model file with no client adapter. A second source for the same id throws.
   *
   * @spec PREG-REQ-7
   */
  addCatalogSource(source: ProviderCatalogSource): void {
    if (this.extraCatalog.some((s) => s.id === source.id)) {
      throw new Error(`Catalog source "${source.id}" is already registered`);
    }
    this.extraCatalog.push(source);
  }

  /**
   * Product catalog: adapter models and catalog-only sources, by catalogOrder.
   * Order 0 is not in the catalog. The array is not edition-filtered.
   *
   * @spec PREG-REQ-7
   */
  catalog(): readonly object[] {
    const sources: { order: number; models: readonly object[] }[] = [];
    for (const adapter of this.byId.values()) {
      if (adapter.catalogOrder === 0) continue;
      sources.push({ order: adapter.catalogOrder, models: adapter.models });
    }
    for (const extra of this.extraCatalog) {
      sources.push({ order: extra.catalogOrder, models: extra.models });
    }
    sources.sort((a, b) => a.order - b.order);
    return sources.flatMap((s) => s.models);
  }

  /** @spec PREG-REQ-5 */
  async openTurn(
    id: string,
    input: ProviderTurnInput,
    openFactory: (config: LLMConfig) => Promise<ILLMClient>,
  ): Promise<ILLMClient> {
    const custom = this.turnClients.get(id);
    if (custom) return custom(input);
    const adapter = this.byId.get(id);
    if (!adapter) throw new Error(`Unsupported LLM provider: ${id}`);
    return openFactory(adapter.turnConfig(input));
  }
}
