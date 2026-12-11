/**
 * A provider adapter. One object per provider id.
 *
 * A later billing spec may add a member on this interface. Adapters do not
 * carry prices, rates, or a billing method.
 *
 * @spec PREG-REQ-3
 */

import type { ProviderTypeId } from '@teros/shared';
import type { ILLMClient } from '../ILLMClient';
import type { LLMConfig } from '../LLMClientFactory';

export interface ProviderCredentialField {
  name: 'apiKey' | 'accessToken' | 'refreshToken' | 'expiresAt' | 'accountId' | 'baseUrl' | 'customHeaders' | 'model';
  required: boolean;
  /** `secret` is the encrypted provider record. `config` is the provider config document. */
  source: 'secret' | 'config';
}

/** How `ProviderService.discoverModels` finds models. The service does the HTTP; the adapter names the kind. */
export type ProviderDiscovery = 'catalog' | 'ollama' | 'openai-compatible';

export interface ProviderCacheInput {
  providerId: string;
  modelString: string;
  modelId?: string;
  reasoningEffort?: string;
  compatibleTemperature?: number;
  terosRouting?: { id: string; version: string };
}

export interface ProviderTurnInput {
  modelString: string;
  modelId: string;
  maxTokens?: number;
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountId?: string;
  providerConfig?: Record<string, any>;
  reasoningEffort?: 'none' | 'low' | 'medium' | 'high';
  capabilities?: { vision?: boolean };
  compatibleTemperature?: number;
  terosRouting?: { id: string; version: string; routing: unknown };
}

export interface ProviderTestInput {
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountId?: string;
  config?: Record<string, any>;
  modelId: string;
  modelString: string;
}

export type ProviderTestPlan =
  | { kind: 'error'; error: string }
  | { kind: 'factory'; config: LLMConfig }
  | { kind: 'teros-router' };

export interface ProviderAdapter {
  readonly id: ProviderTypeId;
  /** False for ollama, openai-compatible, and teros. */
  readonly requiresStoredSecret: boolean;
  readonly credentialFields: readonly ProviderCredentialField[];
  readonly discovery: ProviderDiscovery;
  /** Catalog discovery appends `config.customModel` (openrouter, ollama-cloud). */
  readonly acceptsCustomModel: boolean;
  /** The client-manager cache key includes the OpenAI-compatible temperature. */
  readonly usesCompatibleTemperature: boolean;
  /** Build the LLM client. The key is the one in `config`. No env, file, or other provider. */
  buildClient(config: LLMConfig): Promise<ILLMClient>;
  /** The `LLMConfig` the client manager used to pass to the factory. */
  turnConfig(input: ProviderTurnInput): LLMConfig;
  /** What `testProvider` builds before it calls the factory, or an early failure. */
  testPlan(input: ProviderTestInput): ProviderTestPlan;
  /** Client-manager cache key. The Teros turn runtime replaces the Teros one. */
  cacheKey(input: ProviderCacheInput): string;
  /**
   * Static catalog rows from `models/providers/`, in file order.
   * The backend appends them. Empty until then, and empty for providers
   * that discover models live. `0` catalogOrder means "not in the product catalog".
   *
   * @spec PREG-REQ-7
   */
  models: object[];
  catalogOrder: number;
}

/**
 * A model file whose id is not a client adapter (groq). Same registry,
 * same catalog order, no factory client.
 *
 * @spec PREG-REQ-7
 */
export interface ProviderCatalogSource {
  readonly id: string;
  readonly catalogOrder: number;
  readonly models: readonly object[];
}

export type ProviderTurnClient = (input: ProviderTurnInput) => Promise<ILLMClient>;
