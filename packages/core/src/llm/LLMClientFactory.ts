/**
 * LLM Client Factory
 * Creates LLM client instances based on configuration
 *
 * Supported providers:
 * - 'anthropic': Uses the API key passed in config (the provider record)
 * - 'openai': OpenAI API
 * - 'openrouter': OpenRouter API (multi-provider routing)
 * - 'google': Google AI (Gemini models)
 * - 'zhipu': Z.ai / ZhipuAI (GLM models)
 * - 'zhipu-coding': Z.ai coding API
 * - 'ollama': Local Ollama models
 * - 'helmcode': Helmcode (EU private inference, OpenAI-compatible)
 * - 'nan-builders': NaN Builders (OpenAI-compatible BYOK endpoint)
 */

import { log } from "../logger"
import type { ILLMClient } from './ILLMClient';
import type { OpenAIChatCapabilities } from './openai-model-capabilities';
import { MockLLMAdapter, RecordingLLMAdapter } from '../testing/LLMRecorder';
import { getProviderAdapterRegistry } from './provider-registry';

const MODULE = "LLMClientFactory"

export interface LLMConfig {
  provider: 'anthropic' | 'openai' | 'openrouter' | 'google' | 'zhipu' | 'zhipu-coding' | 'ollama' | 'ollama-cloud' | 'openai-compatible' | 'minimax' | 'teros' | 'cloudflare' | 'fireworks' | 'together' | 'helmcode' | 'nan-builders';
  anthropic?: {
    apiKey: string // The key stored on the provider record. No other source.
    model: string // Model is required
    maxTokens?: number
  }
  openai?: {
    apiKey: string;
    model?: string;
    maxTokens?: number;
    /**
     * Per-model transport overrides. The backend owns the model catalog and may
     * override core's measured defaults (see core/src/llm/
     * openai-model-capabilities.ts) when a catalog entry knows better.
     */
    capabilities?: Partial<OpenAIChatCapabilities>;
  };
  openrouter?: {
    apiKey?: string // Optional - falls back to resolveOpenRouterApiKey, which requires an explicit key (no env fallback)
    model: string // Model is required (e.g., 'deepseek/deepseek-chat', 'openrouter/auto')
    maxTokens?: number
    routingStrategy?: "cheapest" | "fastest" | "best" // For auto-routing
    allowFallbacks?: boolean
    providerOrder?: string[]
    ignoreProviders?: string[]
    siteUrl?: string
    appName?: string
  }
  google?: {
    apiKey: string // Required - Google AI Studio API key
    model: string // Model is required (e.g., 'gemini-2.0-flash', 'gemini-2.5-pro-preview-06-05')
    maxTokens?: number
  }
  zhipu?: {
    apiKey?: string // Optional - can use env ZHIPU_API_KEY
    model: string // Model is required (e.g., 'glm-4.6', 'glm-4', 'glm-4v')
    maxTokens?: number
    baseUrl?: string // Custom base URL
    useChina?: boolean // Use China endpoint instead of overseas
  }
  ollama?: {
    baseUrl: string // Ollama server URL (e.g., 'http://midgar:11434' or 'http://localhost:11434')
    model: string // Model name (e.g., 'qwen2.5:7b-instruct', 'deepseek-r1:latest')
    maxTokens?: number
  }
  'ollama-cloud'?: {
    apiKey: string // API key from https://ollama.com/settings/api-keys
    model: string // Cloud model name (e.g., 'qwen3-coder:480b-cloud', 'deepseek-v3.1:671b-cloud')
    maxTokens?: number
  }
  'openai-compatible'?: {
    baseUrl: string // Custom OpenAI-compatible endpoint URL
    model: string // Model name
    apiKey?: string // Optional Bearer token
    customHeaders?: Record<string, string> // Optional custom headers (e.g., CF Access)
    maxTokens?: number
    temperature?: number
    supportsVision?: boolean
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
  }
  minimax?: {
    apiKey: string // MiniMax Token Plan API key
    model: string // Model name (e.g., 'MiniMax-M2.7')
    maxTokens?: number
  }
  teros?: {
    apiKey: string // upstream API key (system secret: fireworks or together)
    model: string // upstream model string (e.g., 'accounts/fireworks/models/kimi-k2p6')
    maxTokens?: number
    /** Upstream base URL — set by resolveTerosUpstream (TER-617/F3). Defaults to Fireworks. */
    baseUrl?: string
    /** Real upstream label (`fireworks` | `together` | `helmcode`) for telemetry. Defaults to `fireworks`. */
    actualProvider?: string
    /** Whether the upstream model accepts images (from the Teros upstream catalogue, TPROV-REQ-7). */
    vision?: boolean
    /**
     * Thinking-model reasoning budget passed through to the upstream as
     * `reasoning_effort` ('none' | 'low' | 'medium' | 'high'). Fireworks GLM-5.x
     * models are thinking-only — 'low' keeps internal one-off tasks (titles,
     * letters) from burning the whole max_tokens budget on reasoning. 'none'
     * is for models that accept it (deepseek/kimi — F5a voice fast leg: zero
     * reasoning tokens, fastest TTFT).
     */
    reasoningEffort?: 'none' | 'low' | 'medium' | 'high'
  }
  cloudflare?: {
    apiKey: string // Cloudflare API token (user secret)
    accountId: string // Cloudflare account ID (user config)
    model: string // Model name (e.g., '@cf/moonshotai/kimi-k2.5')
    maxTokens?: number
  }
  fireworks?: {
    apiKey: string // Fireworks AI API key (user secret)
    model: string // Model name (e.g., 'accounts/fireworks/models/kimi-k2p6')
    maxTokens?: number
  }
  together?: {
    apiKey: string // Together AI API key (user secret)
    model: string // Model name (e.g., 'meta-llama/Llama-3.3-70B-Instruct-Turbo')
    maxTokens?: number
  }
  helmcode?: {
    apiKey: string // Helmcode API key (user secret, BYOK)
    model: string // Model name (e.g., 'glm5.3')
    maxTokens?: number
  }
  'nan-builders'?: {
    apiKey: string // NaN Builders API key (user secret, BYOK)
    model: string // Model name (e.g., 'qwen3.6')
    maxTokens?: number
  }
}

/**
 * Factory for creating LLM clients
 *
 * @example
 * ```typescript
 * // With API key
 * const client = await LLMClientFactory.create({
 *   provider: 'anthropic',
 *   anthropic: {
 *     apiKey: 'sk-ant-...',
 *     model: 'claude-sonnet-4-5',
 *   }
 * })
 *
 * ```
 */
export class LLMClientFactory {
  /**
   * Create an LLM client based on configuration.
   *
   * Determinism in E2E tests (without touching the callers or the real provider):
   * - TEROS_LLM_REPLAY=<recording.json> → MockLLMAdapter that replays recorded responses
   *   (calls NO provider → no API key, no cost, deterministic). TER-553.
   * - TEROS_LLM_RECORD=<recording.json> → wraps the real adapter to record the calls
   *   (one-time, locally with the real key) and produce the recording CI replays.
   */
  static async create(config: LLMConfig): Promise<ILLMClient> {
    // Record takes priority over replay: when RE-recording locally the override adds
    // TEROS_LLM_RECORD on top of a compose that already carries TEROS_LLM_REPLAY → it must record, not replay
    // (and trying to replay a just-deleted recording would blow up).
    const recordPath = process.env.TEROS_LLM_RECORD
    if (recordPath) {
      log.info(MODULE, "LLM record mode", { recording: recordPath, provider: config.provider })
      return new RecordingLLMAdapter(await LLMClientFactory.createReal(config), recordPath)
    }

    const replayPath = process.env.TEROS_LLM_REPLAY
    if (replayPath) {
      log.info(MODULE, "LLM replay mode (deterministic)", { recording: replayPath })
      return new MockLLMAdapter(replayPath)
    }

    return await LLMClientFactory.createReal(config)
  }

  /**
   * Create the real provider-backed LLM client.
   * The id selects a registered adapter. This method does not branch on it.
   * @spec PREG-REQ-5
   */
  private static async createReal(config: LLMConfig): Promise<ILLMClient> {
    log.info(MODULE, "Creating LLM client", { provider: config.provider })
    const adapter = getProviderAdapterRegistry().get(config.provider)
    if (!adapter) {
      throw new Error(`Unknown LLM provider: ${config.provider}`)
    }
    return adapter.buildClient(config)
  }
}
