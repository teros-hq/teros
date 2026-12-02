import type { ModelDefinition } from "../types"

/**
 * NaN Builders model definitions
 *
 * NaN Builders — OpenAI-compatible inference endpoint (https://api.nan.builders/v1).
 * BYOK: each user brings their own API key (Bearer auth). The endpoint requires
 * a key (GET /v1/models answers 401 without one).
 *
 * Catalog verified against the live API on 2026-12-01 (GET /v1/models + one
 * chat probe per model with a real key): 14 chat models. Non-chat entries
 * (rerank, kokoro, whisper, qwen3-embedding, flux-2-klein, qwen-image-2.1)
 * are omitted. `minimax-h3` is listed upstream but was 403 for the audited
 * key ("This API key does not have access to the requested model") — kept in
 * the catalog for keys that do have access, but never first: the provider
 * test probes the FIRST entry, so the first model must be one every key can
 * reach (glm5.3).
 *
 * Context windows come from the endpoint's `max_input_tokens`; models without
 * it get the 262144 fallback (same as the Helmcode qwen3.6 entry). Vision is
 * a property of the (provider, modelString) PAIR and is NOT copied from the
 * Helmcode catalog: verified against the live NaN endpoint on 2026-12-01 with
 * a 1×1-PNG differential probe (request with vs without image). 7 models
 * accept images (glm5.3-flash, deepseek-v4-flash, kimi-k3.1-pro,
 * qwen3.8-flash, mimo-v2.6-flash, qwen3.6, gemma4); 6 are text-only (glm5.3,
 * deepseek-v4-pro, qwen3.8-max, qwen4-max, hy4, hy4-flash — glm5.3 answers
 * 400 "does not support image" with one); minimax-h3 unknown (403 for the
 * audited key) → false. Flat-rate
 * vs per-token billing unknown → billingType omitted (usage default, no
 * fabricated cost). Pattern: providers/helmcode.ts.
 */
export const MODELS_NAN_BUILDERS: ModelDefinition[] = [
  {
    modelId: "nan-builders-glm5.3",
    provider: "nan-builders",
    name: "GLM 5.3 (NaN Builders)",
    description:
      "Zhipu AI GLM-5.3 via NaN Builders. 1M context, reasoning and function calling. BYOK.",
    modelString: "glm5.3",
    capabilities: { streaming: true, tools: true, vision: false, thinking: true },
    context: { maxTokens: 1048576, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-glm5.3-flash",
    provider: "nan-builders",
    name: "GLM 5.3 Flash (NaN Builders)",
    description:
      "Zhipu AI GLM-5.3 Flash via NaN Builders. 1M context, vision, reasoning and function calling. BYOK.",
    modelString: "glm5.3-flash",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 1048576, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-deepseek-v4-flash",
    provider: "nan-builders",
    name: "DeepSeek V4 Flash (NaN Builders)",
    description:
      "DeepSeek V4 Flash via NaN Builders. 1M context, fast reasoning and function calling. BYOK.",
    modelString: "deepseek-v4-flash",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 1048576, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-deepseek-v4-pro",
    provider: "nan-builders",
    name: "DeepSeek V4 Pro (NaN Builders)",
    description:
      "DeepSeek V4 Pro via NaN Builders. 1M context, reasoning and function calling. BYOK.",
    modelString: "deepseek-v4-pro",
    capabilities: { streaming: true, tools: true, vision: false, thinking: true },
    context: { maxTokens: 1048576, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-kimi-k3.1-pro",
    provider: "nan-builders",
    name: "Kimi K3.1 Pro (NaN Builders)",
    description:
      "Moonshot Kimi K3.1 Pro via NaN Builders. 1M context, reasoning and function calling. BYOK.",
    modelString: "kimi-k3.1-pro",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 1048576, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-qwen3.8-max",
    provider: "nan-builders",
    name: "Qwen3.8 Max (NaN Builders)",
    description:
      "Alibaba Qwen3.8 Max via NaN Builders. 1M context, reasoning and function calling. BYOK.",
    modelString: "qwen3.8-max",
    capabilities: { streaming: true, tools: true, vision: false, thinking: true },
    context: { maxTokens: 1000000, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-qwen3.8-flash",
    provider: "nan-builders",
    name: "Qwen3.8 Flash (NaN Builders)",
    description:
      "Alibaba Qwen3.8 Flash via NaN Builders. 1M context, fast reasoning and function calling. BYOK.",
    modelString: "qwen3.8-flash",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 1000000, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-qwen4-max",
    provider: "nan-builders",
    name: "Qwen4 Max (NaN Builders)",
    description:
      "Alibaba Qwen4 Max via NaN Builders. 1M context, reasoning and function calling. BYOK.",
    modelString: "qwen4-max",
    capabilities: { streaming: true, tools: true, vision: false, thinking: true },
    context: { maxTokens: 1000000, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-hy4",
    provider: "nan-builders",
    name: "HY4 (NaN Builders)",
    description:
      "HY4 via NaN Builders. 1M context and function calling. BYOK.",
    modelString: "hy4",
    capabilities: { streaming: true, tools: true, vision: false, thinking: false },
    context: { maxTokens: 1000000, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-hy4-flash",
    provider: "nan-builders",
    name: "HY4 Flash (NaN Builders)",
    description:
      "HY4 Flash via NaN Builders. 1M context, fast and function calling. BYOK.",
    modelString: "hy4-flash",
    capabilities: { streaming: true, tools: true, vision: false, thinking: false },
    context: { maxTokens: 1000000, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 800000, targetSize: 600000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-mimo-v2.6-flash",
    provider: "nan-builders",
    name: "MiMo V2.6 Flash (NaN Builders)",
    description:
      "Xiaomi MiMo V2.6 Flash via NaN Builders. Fast reasoning and function calling. BYOK.",
    modelString: "mimo-v2.6-flash",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 262144, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 200000, targetSize: 130000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-qwen3.6",
    provider: "nan-builders",
    name: "Qwen3.6 35B (NaN Builders)",
    description:
      "Qwen3.6 35B via NaN Builders. 262K context, vision, reasoning and function calling. BYOK.",
    modelString: "qwen3.6",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 262144, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 200000, targetSize: 130000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-gemma4",
    provider: "nan-builders",
    name: "Gemma 4 26B (NaN Builders)",
    description:
      "Google Gemma 4 26B via NaN Builders. 262K context, vision and function calling. BYOK.",
    modelString: "gemma4",
    capabilities: { streaming: true, tools: true, vision: true, thinking: false },
    context: { maxTokens: 262144, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 200000, targetSize: 130000, protectRecent: 20000 },
    status: "active",
  },
  {
    modelId: "nan-builders-minimax-h3",
    provider: "nan-builders",
    name: "MiniMax H3 (NaN Builders)",
    description:
      "MiniMax H3 via NaN Builders (restricted: not every API key can reach it). BYOK.",
    modelString: "minimax-h3",
    capabilities: { streaming: true, tools: true, vision: false, thinking: false },
    context: { maxTokens: 262144, maxOutputTokens: 32768 },
    defaults: { temperature: 0.7, maxTokens: 4096 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 4096 },
    compaction: { triggerAt: 200000, targetSize: 130000, protectRecent: 20000 },
    status: "active",
  },
]
