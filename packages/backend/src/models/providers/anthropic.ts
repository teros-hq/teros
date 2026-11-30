import type { ModelDefinition } from "../types"

/**
 * anthropic model definitions
 */
export const MODELS_ANTHROPIC: ModelDefinition[] = [
  // ============================================================================
  // ANTHROPIC (API Key) - Claude 4.5 models and the departing 4.x generation
  // https://docs.anthropic.com/en/docs/about-claude/models
  //
  // Lifecycle below mirrors GET /v1/models (checked 2026-11-14): the 4.x
  // entries still answer with lifecycle=active upstream, so only `replacedBy`
  // is declared for them. claude-sonnet-4-5 is the only one upstream already
  // marks deprecated, and it carries the API's own dates. Migration map
  // approved by Pablo on 2026-11-14: one generation step forward.
  // ============================================================================
  {
    modelId: "claude-haiku-4-5",
    provider: "anthropic",
    name: "Claude Haiku 4.5",
    description: "Fastest model with near-frontier intelligence. Best for simple tasks.",
    modelString: "claude-haiku-4-5-20251001",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 200000,
      maxOutputTokens: 64000,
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
      triggerAt: 150000,
      targetSize: 100000,
      protectRecent: 20000,
    },
    // Haiku 5.5 is the current fast tier; 4.5 stays selectable until upstream retires it.
    status: "active",
    replacedBy: "claude-haiku-5-5",
  },
  {
    modelId: "claude-sonnet-4-5",
    provider: "anthropic",
    name: "Claude Sonnet 4.5",
    description: "Best balance of intelligence and speed. Excellent for coding and agents.",
    modelString: "claude-sonnet-4-5-20250929",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 200000,
      maxOutputTokens: 64000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 150000,
      targetSize: 100000,
      protectRecent: 20000,
    },
    // Upstream lifecycle from GET /v1/models/claude-sonnet-4-5-20250929 (2026-11-14):
    // lifecycle "deprecated", deprecated_at 2026-09-30T18:30:00Z, retires_at
    // 2026-11-30T17:00:00Z — both dates are the API's own, not derived. It
    // retires in 16 days, so it is flagged here even though it still resolves:
    // pinned agents keep working and migrate through `replacedBy`.
    status: "deprecated",
    replacedBy: "claude-sonnet-5",
    deprecatedAt: "2026-09-30T18:30:00Z",
    retiresAt: "2026-11-30T17:00:00Z",
  },
  {
    modelId: "claude-sonnet-4-6",
    provider: "anthropic",
    name: "Claude Sonnet 4.6",
    description:
      "Sonnet 4.6 with frontier performance in coding, agents, and professional work. 1M context window.",
    modelString: "claude-sonnet-4-6",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 900000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    // Sonnet 5 replaces the whole 4.x Sonnet line.
    status: "active",
    replacedBy: "claude-sonnet-5",
  },
  {
    modelId: "claude-opus-4-5",
    provider: "anthropic",
    name: "Claude Opus 4.5",
    description: "Premium model combining maximum intelligence with practical performance.",
    modelString: "claude-opus-4-5-20251101",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 200000,
      maxOutputTokens: 64000,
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
      triggerAt: 150000,
      targetSize: 100000,
      protectRecent: 30000,
    },
    // Opus 5 consolidates the 4.x Opus tiers.
    status: "active",
    replacedBy: "claude-opus-5",
  },
  {
    modelId: "claude-opus-4-6",
    provider: "anthropic",
    name: "Claude Opus 4.6",
    description:
      "Opus 4.6 with state-of-the-art reasoning, coding, and agentic workflows. 1M context, 128K output tokens.",
    modelString: "claude-opus-4-6",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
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
      // 850k leaves 150k headroom > maxOutputTokens (128000): a turn at the
      // trigger plus a full-length output stays under the 1M context cap.
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 30000,
    },
    // Opus 5 consolidates the 4.x Opus tiers.
    status: "active",
    replacedBy: "claude-opus-5",
  },
  {
    modelId: "claude-opus-4-7",
    provider: "anthropic",
    name: "Claude Opus 4.7",
    description:
      "Stronger Opus tier for advanced software work and high-stakes reasoning. 1M context, 128K output tokens.",
    modelString: "claude-opus-4-7",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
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
      protectRecent: 30000,
    },
    // Opus 5 consolidates the 4.x Opus tiers.
    status: "active",
    replacedBy: "claude-opus-5",
  },
  {
    modelId: "claude-opus-4-8",
    provider: "anthropic",
    name: "Claude Opus 4.8",
    description:
      "Top Opus model for deep reasoning, coding, and long-horizon agents. 1M context, 128K output tokens.",
    modelString: "claude-opus-4-8",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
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
      protectRecent: 30000,
    },
    // Opus 5 consolidates the 4.x Opus tiers.
    status: "active",
    replacedBy: "claude-opus-5",
  },
  {
    modelId: "claude-sonnet-5",
    provider: "anthropic",
    name: "Claude Sonnet 5",
    description:
      "Latest Sonnet generation. Everyday agent model for coding, planning, and general work. 1M context, cheaper than Sonnet 4.6.",
    modelString: "claude-sonnet-5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    status: "active",
  },
  {
    modelId: "claude-fable-5",
    provider: "anthropic",
    name: "Claude Fable 5",
    description:
      "Mythos-class model above Opus for autonomous knowledge work and controlled agent workflows. 1M context, 128K output tokens.",
    modelString: "claude-fable-5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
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
      protectRecent: 30000,
    },
    // Fable 5.2 is the top Fable tier; 5.1 stays a valid intermediate step.
    status: "active",
    replacedBy: "claude-fable-5-2",
  },
  {
    modelId: "claude-opus-5",
    provider: "anthropic",
    name: "Claude Opus 5",
    description:
      "Fifth-generation Opus for deep reasoning, coding and long-horizon agents. 1M context, 128K output tokens.",
    modelString: "claude-opus-5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    cost: {
      input: 5,
      output: 25,
      cacheRead: 0.5,
      cacheWrite: 6.25,
    },
    billingType: "usage",
    status: "active",
  },
  {
    modelId: "claude-opus-5-5",
    provider: "anthropic",
    name: "Claude Opus 5.5",
    description:
      "Opus-tier reasoning and agentic work at a lower price than Opus 5. 1M context, 128K output tokens.",
    modelString: "claude-opus-5-5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    cost: {
      input: 4,
      output: 20,
      cacheRead: 0.2,
      cacheWrite: 5,
    },
    billingType: "usage",
    status: "active",
  },
  {
    modelId: "claude-sonnet-5-5",
    provider: "anthropic",
    name: "Claude Sonnet 5.5",
    description:
      "Sonnet 5.5, the everyday agent model for coding, planning and general work. 1M context, 128K output tokens.",
    modelString: "claude-sonnet-5-5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    cost: {
      input: 2,
      output: 10,
      cacheRead: 0.1,
      cacheWrite: 2.5,
    },
    billingType: "usage",
    status: "active",
  },
  {
    modelId: "claude-haiku-5-5",
    provider: "anthropic",
    name: "Claude Haiku 5.5",
    description:
      "Fastest 5.5-generation model with near-frontier intelligence. Best for high-volume, well-scoped tasks. 1M context, 128K output tokens.",
    modelString: "claude-haiku-5-5",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    // @todo nira - 2026.11.14 : Haiku 5.5 has tiered pricing above 100k input tokens (0.50/0.625/0.05/2.50); the schema has one cost slot so the <=100k tier is recorded
    cost: {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
    },
    billingType: "usage",
    status: "active",
  },
  {
    modelId: "claude-fable-5-1",
    provider: "anthropic",
    name: "Claude Fable 5.1",
    description:
      "Fable-class model above Opus for autonomous knowledge work and controlled agent workflows. 1M context, 128K output tokens.",
    modelString: "claude-fable-5-1",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    cost: {
      input: 10,
      output: 50,
      cacheRead: 0.25,
      cacheWrite: 12.5,
    },
    billingType: "usage",
    status: "active",
  },
  {
    modelId: "claude-fable-5-2",
    provider: "anthropic",
    name: "Claude Fable 5.2",
    description:
      "Top Fable model for the hardest reasoning and long-horizon autonomous work. 1M context, 128K output tokens.",
    modelString: "claude-fable-5-2",
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      thinking: true,
    },
    context: {
      maxTokens: 1000000,
      maxOutputTokens: 128000,
    },
    defaults: {
      temperature: 0.7,
      maxTokens: 8192,
    },
    reservations: {
      systemPrompt: 4000,
      memory: 8000,
      output: 8192,
    },
    compaction: {
      triggerAt: 850000,
      targetSize: 600000,
      protectRecent: 20000,
    },
    cost: {
      input: 8,
      output: 40,
      cacheRead: 0.2,
      cacheWrite: 10,
    },
    billingType: "usage",
    status: "active",
  },
]
