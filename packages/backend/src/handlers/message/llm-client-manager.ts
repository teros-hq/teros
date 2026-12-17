/**
 * LLM Client Manager
 *
 * Manages LLM client instances with caching and factory pattern.
 * The provider id is resolved through the provider adapter registry.
 *
 * All LLM clients now require user-configured providers (no environment variable fallbacks).
 */

import { getProviderAdapterRegistry, LLMClientFactory, type ILLMClient, type ProviderTurnInput } from '@teros/core';
import { isCloudEdition, type ProviderTypeId } from '@teros/shared';
import type { EffectiveLLMConfig } from '../../services/model-service';
import { modelSettingFor } from '../../services/provider-service';
import { ensureProviderTurnRuntime } from '../../services/provider-turn-runtime';
import { type TerosSizesConfig } from '../../models/providers/teros';

/**
 * The Teros routing that applies to a turn (TPROV-REQ-4): the user's provider
 * config (sizes + failover) and a version so a config edit invalidates the
 * cached client on the next turn (TPROV-NFR-1).
 */
export interface TerosRoutingForTurn {
  id: string;
  version: string;
  routing: TerosSizesConfig;
}

// Cache for LLM clients per provider and model
const llmClientCache = new Map<string, ILLMClient>();

function withOutputBudget(cacheKey: string, maxTokens: number | undefined): string {
  return `${cacheKey}:mt=${maxTokens ?? 'default'}`;
}

export interface LLMClientManagerOptions {
  mockClient?: ILLMClient;
}

/**
 * Resolved provider credentials to inject into LLM client
 */
export interface ResolvedProviderCredentials {
  providerId: string;
  providerType: ProviderTypeId;
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountId?: string;
}

function turnInput(
  config: EffectiveLLMConfig,
  resolvedCredentials: ResolvedProviderCredentials,
  opts: { terosRouting?: TerosRoutingForTurn },
  compatibleTemperature: number | undefined,
): ProviderTurnInput {
  return {
    modelString: config.modelString,
    modelId: config.modelId,
    maxTokens: config.maxTokens,
    apiKey: resolvedCredentials.apiKey,
    accessToken: resolvedCredentials.accessToken,
    refreshToken: resolvedCredentials.refreshToken,
    expiresAt: resolvedCredentials.expiresAt,
    accountId: resolvedCredentials.accountId,
    providerConfig: config.providerConfig,
    reasoningEffort: config.reasoningEffort,
    capabilities: config.capabilities,
    compatibleTemperature,
    terosRouting: opts.terosRouting,
  };
}

/**
 * Creates and manages LLM client instances
 * @spec PREG-REQ-5
 */
export function createLLMClientManager(options: LLMClientManagerOptions = {}) {
  const { mockClient } = options;

  return {
    /**
     * Get or create LLM client for the given configuration.
     * The registry picks the adapter. This method does not branch on the id.
     *
     * @param config - LLM configuration (model, provider, etc.)
     * @param resolvedCredentials - User provider credentials (REQUIRED)
     */
    async getClient(
      config: EffectiveLLMConfig,
      resolvedCredentials: ResolvedProviderCredentials,
      opts: { terosRouting?: TerosRoutingForTurn } = {},
    ): Promise<ILLMClient | null> {
      // If there's a mock LLM client (tests), use it
      if (mockClient) {
        return mockClient;
      }

      ensureProviderTurnRuntime();
      const registry = getProviderAdapterRegistry();
      const provider = resolvedCredentials.providerType;

      // A turn client registered for this id (Teros) builds outside the
      // factory and a failure there propagates, matching the previous path.
      if (registry.hasTurnClient(provider)) {
        const cacheKey = withOutputBudget(
          registry.cacheKeyFor(provider, {
            providerId: resolvedCredentials.providerId,
            modelString: config.modelString,
            modelId: config.modelId,
            terosRouting: opts.terosRouting,
          }),
          config.maxTokens,
        );
        const cached = llmClientCache.get(cacheKey);
        if (cached) return cached;
        const client = await registry.openTurn(
          provider,
          turnInput(config, resolvedCredentials, opts, undefined),
          (factoryConfig) => LLMClientFactory.create(factoryConfig),
        );
        llmClientCache.set(cacheKey, client);
        return client;
      }

      try {
        const adapter = registry.get(provider);
        if (!adapter) {
          throw new Error(`Unsupported LLM provider: ${provider}`);
        }

        const apiKey = resolvedCredentials.apiKey;
        if (!apiKey && !resolvedCredentials.accessToken && adapter.requiresStoredSecret) {
          throw new Error(`No API key or access token found for provider ${resolvedCredentials.providerId}`);
        }

        const compatibleTemperature = adapter.usesCompatibleTemperature
          ? modelSettingFor(config.providerConfig, config.modelString)?.temperature ??
            (isCloudEdition() ? undefined : config.temperatureUserOverride)
          : undefined;
        const cacheKey = withOutputBudget(
          registry.cacheKeyFor(provider, {
            providerId: resolvedCredentials.providerId,
            modelString: config.modelString,
            modelId: config.modelId,
            reasoningEffort: config.reasoningEffort,
            compatibleTemperature,
            terosRouting: opts.terosRouting,
          }),
          config.maxTokens,
        );
        if (llmClientCache.has(cacheKey)) {
          return llmClientCache.get(cacheKey)!;
        }

        const client = await registry.openTurn(
          provider,
          turnInput(config, resolvedCredentials, opts, compatibleTemperature),
          (factoryConfig) => LLMClientFactory.create(factoryConfig),
        );

        llmClientCache.set(cacheKey, client);
        console.log(
          `[LLMClientManager] Created client for ${provider}:${config.modelString} ` +
            `(provider: ${resolvedCredentials.providerId})`,
        );
        return client;
      } catch (error) {
        console.error(`[LLMClientManager] Failed to create client:`, error);
        return null;
      }
    },

    /**
     * Clear cached client for a specific config
     */
    clearCache(provider: string, modelString: string): void {
      const cacheKey = `${provider}:${modelString}`;
      llmClientCache.delete(cacheKey);
    },

    /**
     * Clear all cached clients whose key starts with `providerId:`.
     * Used when a provider's credentials are rotated (updateProvider /
     * setProviderSecrets) so stale clients with the old API key don't
     * survive until the next backend restart (TER-617 secondary fix).
     */
    clearCacheForProvider(providerId: string): void {
      const prefix = `${providerId}:`;
      for (const key of llmClientCache.keys()) {
        if (key.startsWith(prefix)) {
          llmClientCache.delete(key);
        }
      }
    },

    /**
     * Clear all cached clients
     */
    clearAllCache(): void {
      llmClientCache.clear();
    },
  };
}

export type LLMClientManager = ReturnType<typeof createLLMClientManager>;
