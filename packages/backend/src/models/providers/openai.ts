import type { ModelDefinition } from "../types"

/**
 * openai model definitions
 */
export const MODELS_OPENAI: ModelDefinition[] = [
  // ============================================================================
  // OPENAI
  // https://platform.openai.com/docs/models
  //
  // Reconciled against the live GET /v1/models (96 ids) on 2026-11-14. Only the
  // ids we list are checked; OpenAI serves undated aliases by design
  // (gpt-5.5, gpt-6-sol) so an undated modelString is not a typo.
  // ============================================================================

  // ============================================================================
  // GPT-6 Generation (2026)
  // https://developers.openai.com/api/docs/models
  //
  // Verified against the official pricing page and per-model docs on 2026-11-14.
  // Runtime caveat, probe-verified the same day against /v1/chat/completions:
  //  - These models reject `temperature` other than the default (1), so their
  //    `defaults.temperature` is 1 by necessity, not by taste.
  //  - Function tools only work on this endpoint with `reasoning_effort: "none"`;
  //    our OpenAILLMAdapter does not forward `reasoning_effort` yet.
  //  - They reject `max_tokens` (they want `max_completion_tokens`), which the
  //    adapter only sends for model strings starting with "o".
  // capabilities below describe the *model* per the official docs, not what our
  // transport does with it today. The adapter gaps above are tracked in their own
  // task; until it lands, these entries are selectable but not yet callable.
  // ============================================================================
  {
    modelId: "gpt-6-astra",
    provider: "openai",
    name: "GPT-6 Astra",
    description:
      "OpenAI's most capable model for complex reasoning, coding, computer use, research and document creation. 1.05M context.",
    modelString: "gpt-6-astra",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 16384,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 16384,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 10,
      output: 50,
      cacheRead: 1,
    },
    // @todo nira - 2026.11.14 : parked, not active, until the adapter can reach
    // /v1/responses. Probe-verified 2026-11-14 against /v1/chat/completions: this
    // model is stuck in a Catch-22 with function tools — without
    // `reasoning_effort` the endpoint answers "Function tools with reasoning_effort
    // are not supported", with `reasoning_effort: "low"` the same, and with
    // `reasoning_effort: "none"` the model rejects it (its floor is `low`). Agents
    // always send tools, so this entry would fail on the very first turn.
    // /v1/responses works fine for this model (verified, status=completed).
    status: "disabled",
  },
  {
    modelId: "gpt-6.1-sol",
    provider: "openai",
    name: "GPT-6.1 Sol",
    description:
      "Near-Astra performance for complex coding, computer use and professional work, at a lower cost. 1.05M context.",
    modelString: "gpt-6.1-sol",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 2,
      output: 10,
      cacheRead: 0.1,
    },
    // @todo nira - 2026.11.14 : parked, not active, until the adapter can reach
    // /v1/responses. Same Catch-22 with function tools as gpt-6-astra, verified
    // 2026-11-14: `reasoning_effort` absent or `low` → "Function tools with
    // reasoning_effort are not supported", `none` → rejected (floor is `low`).
    // /v1/responses works (status=completed). Flip to "active" when that path lands.
    status: "disabled",
  },
  {
    modelId: "gpt-6-sol",
    provider: "openai",
    name: "GPT-6 Sol",
    description:
      "The GPT-6 workhorse, built to power complex coding and agentic workflows. 1.05M context.",
    modelString: "gpt-6-sol",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 2,
      output: 10,
      cacheRead: 0.2,
    },
    status: "active",
  },
  {
    modelId: "gpt-6.1-terra",
    provider: "openai",
    name: "GPT-6.1 Terra",
    description:
      "Fast, efficient GPT-6.1 for visual reasoning, precise computer use and clear, natural writing. 1.05M context.",
    modelString: "gpt-6.1-terra",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 1,
      output: 5,
      cacheRead: 0.05,
    },
    status: "active",
  },
  {
    modelId: "gpt-6-luna",
    provider: "openai",
    name: "GPT-6 Luna",
    description:
      "The most efficient GPT-6 tier, for focused high-volume tasks. 1.05M context.",
    modelString: "gpt-6-luna",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
    },
    status: "active",
  },

  // --- GPT-5 Series (Flagship) ---
  {
    modelId: "gpt-5.6-sol",
    provider: "openai",
    name: "GPT-5.6 Sol",
    description:
      "OpenAI's latest flagship model. Superior coding, reasoning, and agentic capabilities. 1.05M context.",
    modelString: "gpt-5.6-sol",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      // 850k leaves 200k headroom > maxOutputTokens (128000): a turn at the
      // trigger plus a full-length output stays under the 1.05M context cap.
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 5,
      output: 30,
    },
    status: "active",
  },
  {
    modelId: "gpt-5.6-terra",
    provider: "openai",
    name: "GPT-5.6 Terra",
    description:
      "GPT-5.6 tier that balances intelligence and cost; roughly the mini tier of earlier GPT-5 families. 1.05M context.",
    modelString: "gpt-5.6-terra",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 2,
      output: 12,
      cacheRead: 0.2,
    },
    status: "active",
  },
  {
    modelId: "gpt-5.6-luna",
    provider: "openai",
    name: "GPT-5.6 Luna",
    description:
      "GPT-5.6 tier for cost-sensitive, high-volume workloads; roughly the nano tier of earlier GPT-5 families. 1.05M context.",
    modelString: "gpt-5.6-luna",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 0.2,
      output: 1.2,
      cacheRead: 0.02,
    },
    status: "active",
  },
  {
    modelId: "gpt-5.4-nano",
    provider: "openai",
    name: "GPT-5.4 Nano",
    description:
      "Cheapest GPT-5.4-class model for classification, extraction, ranking and sub-agents. 400K context.",
    modelString: "gpt-5.4-nano",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 400000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 300000,
      targetSize: 200000,
      protectRecent: 15000,
    },
    cost: {
      input: 0.2,
      output: 1.25,
      cacheRead: 0.02,
    },
    // Upstream marks it Deprecated (verified 2026-11-14 on the model card); it
    // still resolves, so we keep it for pinned agents and point at its successor.
    // Upstream shutdown_date from GET /v1/models, checked 2026-11-14.
    retiresAt: "2027-04-01",
    status: "deprecated",
    replacedBy: "gpt-5.6-luna",
    deprecatedAt: "2026-11-14",
  },
  {
    // @todo nira - 2026.11.14 : parked because it is Responses-API only.
    // Probe-verified 2026-11-14: /v1/chat/completions answers "This is not a chat
    // model", and even /v1/responses rejects `temperature`. It only becomes usable
    // once OpenAILLMAdapter speaks /v1/responses; flip to "active" then. Pricing
    // ($30 in / $180 out per 1M) comes from the official pricing page.
    modelId: "gpt-5.4-pro",
    provider: "openai",
    name: "GPT-5.4 Pro",
    description:
      "Highest-precision GPT-5.4 tier that spends more compute per answer. 1.05M context. Responses API only.",
    modelString: "gpt-5.4-pro",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 1,
      maxTokens: 16384,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 16384,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    cost: {
      input: 30,
      output: 180,
    },
    status: "disabled",
  },

  {
    modelId: "gpt-5.5",
    provider: "openai",
    name: "GPT-5.5",
    description:
      "OpenAI's flagship frontier model for coding, computer use, research, and knowledge work. 1M context.",
    modelString: "gpt-5.5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      // 850k leaves 200k headroom > maxOutputTokens (128000): a turn at the
      // trigger plus a full-length output stays under the 1.05M context cap.
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    status: "active",
  },
  {
    modelId: "gpt-5.5-pro",
    provider: "openai",
    name: "GPT-5.5 Pro",
    description: "Highest-accuracy GPT-5.5 tier for slower, precision-heavy reasoning and coding.",
    modelString: "gpt-5.5-pro",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 16384,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 16384,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    status: "disabled", // Enable for premium use cases
  },
  {
    modelId: "gpt-5.4",
    provider: "openai",
    name: "GPT-5.4",
    description:
      "Agent-ready GPT for coding and computer-use workflows at a lower cost than GPT-5.5. 1M context.",
    modelString: "gpt-5.4",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1050000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 25000,
    },
    status: "active",
  },
  {
    modelId: "gpt-5.4-mini",
    provider: "openai",
    name: "GPT-5.4 Mini",
    description: "Strong small GPT for subagents, quick tool use, and high-volume workloads.",
    modelString: "gpt-5.4-mini",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 400000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 300000,
      targetSize: 200000,
      protectRecent: 15000,
    },
    status: "active",
  },
  {
    modelId: "gpt-5.2",
    provider: "openai",
    name: "GPT-5.2",
    description:
      "GPT-5.2 flagship generation. Strong for advanced reasoning, coding, and agentic tasks.",
    modelString: "gpt-5.2",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 400000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 8192,
    },
    compaction: {
      triggerAt: 300000,
      targetSize: 200000,
      protectRecent: 25000,
    },
    status: "active",
  },
  {
    modelId: "gpt-5-mini",
    provider: "openai",
    name: "GPT-5 Mini",
    description: "Cost-efficient GPT-5 variant for high-throughput workloads.",
    modelString: "gpt-5-mini",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 400000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 300000,
      targetSize: 200000,
      protectRecent: 15000,
    },
    // Upstream shutdown_date from GET /v1/models, checked 2026-11-14. It
    // retires in 27 days, so it is flagged here while it still resolves: pinned
    // agents keep working and migrate through `replacedBy`. The replacement is
    // probe-verified callable through our transport (2026-11-15, plain + tools);
    // that is the contract `replacedBy` requires — pointing it at a model the
    // adapter cannot invoke would turn the declarative migration into an
    // incident generator.
    status: "deprecated",
    replacedBy: "gpt-5.6-luna",
    deprecatedAt: "2026-11-14",
    retiresAt: "2026-12-11",
  },

  // --- O-Series (Reasoning) ---
  {
    modelId: "o3",
    provider: "openai",
    name: "o3",
    description: "OpenAI's advanced reasoning model with strong multimodal capabilities.",
    modelString: "o3",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 200000,
      maxOutputTokens: 100000,
    },
    defaults: {
      temperature: 1.0, // o-series uses fixed temperature
      maxTokens: 32768,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 32768,
    },
    compaction: {
      triggerAt: 150000,
      targetSize: 100000,
      protectRecent: 25000,
    },
    // Upstream shutdown_date from GET /v1/models, checked 2026-11-14. It
    // retires in 27 days, so it is flagged here while it still resolves: pinned
    // agents keep working and migrate through `replacedBy`. The replacement is
    // probe-verified callable through our transport (2026-11-15, plain + tools);
    // that is the contract `replacedBy` requires — pointing it at a model the
    // adapter cannot invoke would turn the declarative migration into an
    // incident generator.
    status: "deprecated",
    replacedBy: "gpt-6-sol",
    deprecatedAt: "2026-11-14",
    retiresAt: "2026-12-11",
  },
  // @fixme nira - 2026.11.14 : "o3-pro" is NOT returned by GET /v1/models as of
  // 2026-11-14 (verified with the real key: 96 models, no o3-pro among them;
  // o3 itself is there with snapshot o3-2025-04-16). It stays disabled on
  // purpose — the pricing page still lists an o3-pro row, so the SKU likely
  // exists but is not exposed on this account. Do NOT re-enable without a
  // live chat/completions call succeeding first.
  {
    modelId: "o3-pro",
    provider: "openai",
    name: "o3 Pro",
    description: "o3 with extended reasoning time for more reliable outputs on complex tasks.",
    modelString: "o3-pro",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 200000,
      maxOutputTokens: 100000,
    },
    defaults: {
      temperature: 1.0,
      maxTokens: 32768,
    },
    reservations: {
      systemPrompt: 6000,
      memory: 12000,
      output: 32768,
    },
    compaction: {
      triggerAt: 150000,
      targetSize: 100000,
      protectRecent: 25000,
    },
    status: "disabled", // Enable for premium use cases
  },
  // @fixme nira - 2026.11.14 : "o4-mini" is NOT returned by GET /v1/models as of
  // 2026-11-14 (96 models, no o4-mini; the o-series survivors are o3 and
  // o3-pro). It used to be "active" here, which was wrong — an agent pinned to
  // it would fail at request time. Demoted to "disabled" the same day; the entry
  // is kept only so historical pins stay resolvable. Do NOT re-enable without a
  // successful live call to this exact model id first.
  {
    modelId: "o4-mini",
    provider: "openai",
    name: "o4 Mini",
    description: "High-volume reasoning model. Fast and cost-efficient.",
    modelString: "o4-mini",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 200000,
      maxOutputTokens: 100000,
    },
    defaults: {
      temperature: 1.0,
      maxTokens: 16384,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 16384,
    },
    compaction: {
      triggerAt: 100000,
      targetSize: 80000,
      protectRecent: 15000,
    },
    // disabled 2026-11-14: the ID is gone upstream (see the note above).
    status: "disabled",
  },

  // --- GPT-4.1 Series ---
  {
    modelId: "gpt-4.1",
    provider: "openai",
    name: "GPT-4.1",
    description:
      "Excellent for coding and precise instruction following. Replaces GPT-4.5 preview.",
    modelString: "gpt-4.1",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: false,
    },
    context: {
      maxTokens: 1047576,
      maxOutputTokens: 32768,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 800000,
      targetSize: 500000,
      protectRecent: 15000,
    },
    // Upstream shutdown_date from GET /v1/models, checked 2026-11-14.
    retiresAt: "2027-01-14",
    status: "active",
  },
  {
    modelId: "gpt-4.1-mini",
    provider: "openai",
    name: "GPT-4.1 Mini",
    description: "Cost-efficient GPT-4.1 variant for high-throughput use cases.",
    modelString: "gpt-4.1-mini",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: false,
    },
    context: {
      maxTokens: 1047576,
      maxOutputTokens: 32768,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 2000,
      memory: 4000,
      output: 4096,
    },
    compaction: {
      triggerAt: 800000,
      targetSize: 500000,
      protectRecent: 10000,
    },
    // Upstream shutdown_date from GET /v1/models, checked 2026-11-14.
    retiresAt: "2027-01-14",
    status: "active",
  },

  // --- Legacy (still available but superseded) ---
  {
    modelId: "gpt-4o",
    provider: "openai",
    name: "GPT-4o (Legacy)",
    description: "Multimodal model with image capabilities. Migrating to GPT-4.1/5.x.",
    modelString: "gpt-4o",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: false,
    },
    context: {
      maxTokens: 128000,
      maxOutputTokens: 16384,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 4096,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 4096,
    },
    compaction: {
      triggerAt: 100000,
      targetSize: 80000,
      protectRecent: 15000,
    },
    // Upstream shutdown_date from GET /v1/models, checked 2026-11-14.
    retiresAt: "2027-01-14",
    status: "disabled", // Legacy, use gpt-4.1 or gpt-5.2 instead
  },
]
