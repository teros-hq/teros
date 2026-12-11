/**
 * Model Definitions
 *
 * SINGLE SOURCE OF TRUTH for all LLM model definitions.
 *
 * This file is imported by:
 * - sync-models.ts: To sync models to MongoDB
 * - provider-service.ts: To discover models for user providers
 *
 * When adding a new model, add it to that provider's file under ./providers/.
 * The registry concatenates those files (PREG-REQ-7). This module does not
 * list them.
 *
 * Providers:
 * - 'anthropic': Uses API key authentication
 * - 'openai': OpenAI API
 * - 'openrouter': OpenRouter unified API (400+ models)
 * - 'google': Google AI (Gemini models)
 * - 'groq': Groq API (fast inference)
 * - 'zhipu': Z.ai / ZhipuAI (GLM models)
 * - 'zhipu-coding': Z.ai coding API
 * - 'minimax': MiniMax Token Plan (Anthropic-compatible API)
 * - 'ollama-cloud': Ollama Cloud hosted inference (https://ollama.com/v1, requires API key)
 * - 'teros': Teros official provider via Fireworks AI (Zero Data Retention, OpenAI-compatible API, system secret)
 * - 'fireworks': Fireworks AI (Zero Data Retention, OpenAI-compatible API, user-owned)
 * - 'together': Together AI (OpenAI-compatible API for 200+ open-source models, user-owned)
 * - 'helmcode': Helmcode (EU private inference, open-weight models, flat-rate, BYOK, OpenAI-compatible API)
 * - 'nan-builders': NaN Builders (OpenAI-compatible BYOK endpoint, https://api.nan.builders/v1)

 */

import { type ModelDefinition } from './types';
import { isProviderTypeAllowedInEdition } from '@teros/shared';
import { buildModelCatalog } from './provider-catalog';

// Re-export ModelDefinition so existing importers of definitions.ts keep working
export type { ModelDefinition };

/**
 * All available LLM models — each provider file, via its adapter, in the
 * historical order (PREG-REQ-7).
 *
 * NOTE: this array is intentionally UNFILTERED by edition. `sync-models.ts`
 * treats it as the complete source of truth and DELETES database rows absent
 * from it — edition-filtering here would make a cloud `sync-models` run wipe
 * the local-ollama rows a self-hosted deployment needs. Edition gating stays
 * in `isProviderTypeAllowedInEdition` (the one table from PREG-REQ-2), used
 * by the accessors below, never in this array.
 *
 * @spec PREG-REQ-7
 */
export const MODEL_DEFINITIONS: ModelDefinition[] = buildModelCatalog();

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Get models filtered by provider type
 */
export function getModelsByProvider(providerType: string): ModelDefinition[] {
  if (!isProviderTypeAllowedInEdition(providerType)) return [];
  return MODEL_DEFINITIONS.filter((m) => m.provider === providerType);
}

/**
 * Get only active models
 */
export function getActiveModels(): ModelDefinition[] {
  return MODEL_DEFINITIONS.filter(
    (m) => m.status === 'active' && isProviderTypeAllowedInEdition(m.provider),
  );
}

/**
 * Get active models for a specific provider
 */
export function getActiveModelsByProvider(providerType: string): ModelDefinition[] {
  if (!isProviderTypeAllowedInEdition(providerType)) return [];
  return MODEL_DEFINITIONS.filter((m) => m.provider === providerType && m.status === 'active');
}
