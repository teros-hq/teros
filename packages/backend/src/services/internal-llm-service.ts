/**
 * Internal LLM Service
 *
 * Provides LLM capabilities for internal system tasks like:
 * - Channel auto-naming
 * - Suggested prompts, new-chat letters, agent profiles
 * - Transcript cleaning
 * - Conversation summarization
 *
 * Edition (ILT-REQ-3): the cloud edition keeps the Teros provider — the
 * credential-free, size-routed path (TPROV-REQ-8), provisioned on demand for
 * the system user, so a fresh environment works with no seeds or migrations.
 * The self-hosted edition has no Teros upstream keys: there every task runs on
 * the default provider and model of the person it is for (ILT-REQ-1),
 * resolved the way a chat resolves it, and is skipped quietly when that person
 * has no working provider (ILT-REQ-2).
 *
 * Latency lane (TLANE-REQ-4): these calls run outside an agent turn and go on
 * the `background` lane unless the call site declares `interactive` because a
 * person is waiting on the result (transcript cleaner, agent.generate-profile).
 *
 * @spec TLANE-REQ-4, ILT-REQ-1, ILT-REQ-2, ILT-REQ-3
 */

import type { ILLMClient } from "@teros/core"
import type { Db } from "mongodb"
import { TEROS_EDITION, type TerosEdition } from "@teros/shared"
import { COLLECTIONS } from "../db/collections"
import { collection } from "../db/helpers"
import type { ProviderModel, ProviderService, UserProviderRecord } from "./provider-service"
import { TerosRouterClient } from "./teros-router-client"
import { getUserTerosProviderConfig } from "./billing-gate"
import { sizeForLegacyModelId, TEROS_LANES, type TerosLane } from "../models/providers/teros"
import { secrets as secretsManager } from "../secrets/secrets-manager"
import type { EffectiveLLMConfig } from "./model-service"
import {
  createLLMClientManager,
  type ResolvedProviderCredentials,
  type TerosRoutingForTurn,
} from "../handlers/message/llm-client-manager"

export interface InternalLLMServiceConfig {
  /** Model ID to use on the cloud edition (a Teros size id, e.g. 'teros-s') */
  modelId: string
  /** The person the task is for (ILT-REQ-1). Absent → the person of this install. */
  userId?: string
  /** Deployment edition the service runs under (ILT-REQ-3). Defaults to the process edition. */
  edition?: TerosEdition
}

// Cheap Teros-provider model for internal one-off tasks (letters, titles).
// Teros provider is credential-free for users — its upstream key comes from
// system secrets via resolveTerosUpstream, so this works on any deployment.
// glm-5p3-flash is a thinking-only model: reasoning_effort 'low' is REQUIRED
// (Fireworks rejects 'none') or it burns the whole budget reasoning and
// returns no content.
// TPROV-REQ-8: internal one-off tasks run on size S (the config says which upstream model).
const DEFAULT_MODEL_ID = "teros-s"
const SYSTEM_USER_ID = "system"
/** Default output headroom of the client; per-call `maxTokens` overrides it. */
const DEFAULT_MAX_TOKENS = 1000
/** Context window assumed for a provider model that advertises none. */
const DEFAULT_CONTEXT_TOKENS = 200_000

export class InternalLLMService {
  private client: ILLMClient | null = null
  private modelId: string
  private readonly edition: TerosEdition
  private readonly userId?: string
  private readonly llmClientManager = createLLMClientManager()
  /** The skip is noted once per service instance, never per task (ILT-REQ-2). */
  private skipNoted = false

  constructor(
    private db: Db,
    private providerService: ProviderService,
    config?: Partial<InternalLLMServiceConfig>,
  ) {
    this.modelId = config?.modelId || DEFAULT_MODEL_ID
    this.edition = config?.edition ?? TEROS_EDITION
    this.userId = config?.userId
  }

  /**
   * Initialize the LLM client
   * Called lazily on first use. `null` when the edition cannot resolve a
   * provider for this task — the callers then degrade quietly (ILT-REQ-2).
   */
  private async ensureClient(): Promise<ILLMClient | null> {
    if (this.client) {
      return this.client
    }

    this.client = this.edition === "cloud" ? await this.createTerosClient() : await this.createPersonClient()
    return this.client
  }

  /**
   * Cloud (ILT-REQ-3): the credential-free Teros provider of the system user,
   * on size S, exactly as before this edition split.
   */
  private async createTerosClient(): Promise<ILLMClient> {
    // Self-heal FIRST (order matters — this used to run after a 0-providers
    // throw, making it dead code on a fresh environment): ensure the
    // credential-free Teros provider exists for the system user. Idempotent
    // no-op when already provisioned. The virtual `system` user is not in the
    // `users` collection, so migrations that iterate users never provision it —
    // this call is the only path that does.
    await this.providerService.ensureDefaultTerosProvider(SYSTEM_USER_ID)

    // Policy: internal LLM tasks on the cloud edition ALWAYS use the Teros
    // provider. No fallback to "any active provider" — one path, the
    // credential-free one.
    const providers = await this.providerService.listUserProviders(SYSTEM_USER_ID)
    const provider = providers.find((p) => p.providerType === "teros" && p.status === "active")
    if (!provider) {
      // After ensureDefaultTerosProvider this should be unreachable, but keep a
      // safety check with an actionable message.
      throw new Error(
        "[InternalLLM] Teros provider unavailable for system user — ensureDefaultTerosProvider failed (check .secrets/system/fireworks.json)",
      )
    }

    // Find the requested model in this provider
    const model = provider.models.find((m) => m.modelId === this.modelId)
    if (!model) {
      // Fallback to first available model
      const fallbackModel = provider.models[0]
      console.warn(`[InternalLLM] Model ${this.modelId} not found, using ${fallbackModel.modelId}`)
      this.modelId = fallbackModel.modelId
    }

    const modelToUse = model || provider.models[0]

    console.log(
      `[InternalLLM] Using model: ${modelToUse.modelId} (${provider.providerType}) from system provider`,
    )

    // Always the credential-free Teros provider: the size router resolves the
    // upstream/model from the default config + system secrets (TPROV-REQ-8).
    const cfg = await getUserTerosProviderConfig(this.db, SYSTEM_USER_ID)
    if (!cfg?.sizes || !cfg.failover) {
      throw new Error("[InternalLLM] Teros provider config has no size routes — run migrations 20261103_001 and 20261109_001")
    }
    const client = new TerosRouterClient({
      size: sizeForLegacyModelId(modelToUse.modelId),
      config: { sizes: cfg.sizes, failover: cfg.failover },
      secrets: secretsManager,
      maxTokens: DEFAULT_MAX_TOKENS,
    })
    if (TEROS_LANES.some((lane) => !client.primaryRoute(lane))) {
      throw new Error("[InternalLLM] Teros upstream not configured (missing system secret for the configured upstream)")
    }
    return client
  }

  /**
   * Self-hosted (ILT-REQ-1): the default provider and model of the person the
   * task is for, resolved like a chat. `null` when there is none (ILT-REQ-2).
   */
  private async createPersonClient(): Promise<ILLMClient | null> {
    try {
      const userId = await this.resolveTaskUserId()
      if (!userId) {
        return this.skipTask("no person with a default provider on this install")
      }

      const resolved = await this.providerService.resolveUserDefaultProvider(userId)
      if (!resolved?.model) {
        return this.skipTask(`user ${userId} has no active default provider`)
      }

      const { provider, model, secrets } = resolved
      const terosRouting = provider.providerType === "teros" ? await this.terosRoutingFor(userId) : null
      if (provider.providerType === "teros" && !terosRouting) {
        return this.skipTask(`the Teros provider of user ${userId} has no size routes`)
      }

      const client = await this.llmClientManager.getClient(
        this.llmConfigFor(provider, model),
        {
          providerId: provider.providerId,
          providerType: provider.providerType as ResolvedProviderCredentials["providerType"],
          apiKey: secrets.apiKey,
          accessToken: secrets.accessToken,
          refreshToken: secrets.refreshToken,
          expiresAt: secrets.expiresAt,
          accountId: secrets.accountId,
        },
        terosRouting ? { terosRouting } : {},
      )
      if (!client) {
        return this.skipTask(`no client for the default provider of user ${userId}`)
      }

      console.debug(
        `[InternalLLM] Using ${provider.providerType}:${model.modelId} from the default provider of user ${userId}`,
      )
      return client
    } catch (error) {
      return this.skipTask(error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * The person an internal task runs for: the one the caller named, otherwise
   * the person of this install (a self-hosted install is one person; the
   * virtual `system` user is never a person).
   */
  private async resolveTaskUserId(): Promise<string | null> {
    if (this.userId) {
      return this.userId
    }
    const [person] = await collection<{ userId: string; providerId: string; createdAt?: string }>(
      this.db,
      COLLECTIONS.userProviders,
    )
      .find({ isDefault: true, status: "active", userId: { $ne: SYSTEM_USER_ID } })
      .sort({ createdAt: 1, providerId: 1 })
      .limit(1)
      .toArray()
    return person?.userId ?? null
  }

  /** The Teros routing that applies to this person's turns (TPROV-REQ-4). */
  private async terosRoutingFor(userId: string): Promise<TerosRoutingForTurn | null> {
    const cfg = await getUserTerosProviderConfig(this.db, userId)
    if (!cfg?.sizes || !cfg.failover) {
      return null
    }
    const updatedAt = cfg.updatedAt instanceof Date ? cfg.updatedAt.toISOString() : String(cfg.updatedAt)
    return { id: cfg._id, version: updatedAt, routing: { sizes: cfg.sizes, failover: cfg.failover } }
  }

  /** The chat config of a resolved person provider, for the shared client manager. */
  private llmConfigFor(provider: UserProviderRecord, model: ProviderModel): EffectiveLLMConfig {
    const capabilities = model.capabilities
    return {
      modelId: model.modelId,
      provider: provider.providerType as EffectiveLLMConfig["provider"],
      modelString: model.modelString,
      temperature: 0.3,
      maxTokens: model.context?.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
      capabilities,
      context: model.context ?? {
        maxTokens: DEFAULT_CONTEXT_TOKENS,
        maxOutputTokens: DEFAULT_MAX_TOKENS,
      },
      compaction: { triggerAt: 0, targetSize: 0, protectRecent: 0 },
      providerConfig: provider.config,
      ...(provider.providerType === "openai-compatible" ? { reasoningEffort: "none" as const } : {}),
    }
  }

  /** Note the skip once (debug, never error) and let the caller degrade. */
  private skipTask(reason: string): null {
    if (!this.skipNoted) {
      this.skipNoted = true
      console.debug(`[InternalLLM] Task skipped — no working provider: ${reason}`)
    }
    return null
  }

  /**
   * Generate a channel name based on conversation context
   */
  async generateChannelName(
    messages: Array<{ role: string; text: string }>,
  ): Promise<string | null> {
    try {
      const client = await this.ensureClient()
      if (!client) {
        return null
      }

      const conversationContext = messages.map((m) => `${m.role}: ${m.text}`).join("\n")

      const prompt = `Generate a conversation title. Follow ALL rules or your output will be rejected.

MANDATORY FORMAT (will be rejected if violated):
✓ Exactly ONE line (no \\n characters)
✓ 5-10 words, max 70 characters
✓ Same language as conversation
✓ Plain text only (no quotes, asterisks, formatting)

CONTENT:
✓ Main topic or user objective
✓ Specific details (tech, names, actions)
✓ Only what was discussed (no assumptions)

EXAMPLES OF VALID OUTPUT:
Debugging login error in React Native app
Setting up push notifications on iOS
Q3 sales analysis for presentation

INVALID OUTPUT (DO NOT OUTPUT THESE):
❌ "Based on...", "Here's...", "Title:"
❌ Multiple lines or explanations
❌ Questions like "I need more context..."
❌ Generic titles like "Programming help"

Conversation:
${conversationContext}

Output (title only, one line):`

      let generatedText = ""

      await client.streamMessage({
        messages: [
          {
            info: {
              id: "internal-naming",
              sessionID: "internal",
              role: "user",
              time: { created: Date.now() },
            },
            parts: [
              {
                type: "text",
                id: "part-1",
                sessionID: "internal",
                messageID: "internal-naming",
                text: prompt,
              },
            ],
          },
        ],
        // Thinking models (default teros-glm-5p3-flash) spend budget on
        // reasoning before content — 30 tokens produced empty titles.
        maxTokens: 500,
        lane: "background", // TLANE-REQ-4: titles are not waited on
        callbacks: {
          onText: (chunk) => {
            generatedText += chunk
          },
        },
      })

      const title = generatedText.trim()

      if (!title) {
        return null
      }

      console.log(`[InternalLLM] Generated channel name: "${title}"`)
      return title
    } catch (error) {
      console.error("[InternalLLM] Error generating channel name:", error)
      return null
    }
  }

  /**
   * Generate structured text (e.g. JSON) for internal features that need more
   * than a one-liner — like the new-conversation letter. Same provider setup
   * as generateChannelName but with a configurable token budget.
   */
  async generateStructured(prompt: string, maxTokens = 1200): Promise<string | null> {
    try {
      const client = await this.ensureClient()
      if (!client) {
        return null
      }

      let generatedText = ""

      await client.streamMessage({
        messages: [
          {
            info: {
              id: "internal-structured",
              sessionID: "internal",
              role: "user",
              time: { created: Date.now() },
            },
            parts: [
              {
                type: "text",
                id: "part-1",
                sessionID: "internal",
                messageID: "internal-structured",
                text: prompt,
              },
            ],
          },
        ],
        maxTokens,
        lane: "background", // TLANE-REQ-4: letters, suggested prompts
        callbacks: {
          onText: (chunk) => {
            generatedText += chunk
          },
        },
      })

      const result = generatedText.trim()
      if (!result) {
        return null
      }

      return result
    } catch (error) {
      console.error("[InternalLLM] Error generating structured text:", error)
      return null
    }
  }

  /**
   * Generic one-shot text generation for internal features (e.g.
   * agent.generate-profile). Same stream-with-accumulator pattern as the
   * other generators, but errors propagate to the caller (the handler wraps
   * them into its own error reporting) and the trimmed text is returned as-is
   * — an empty response is the caller's business. An empty string is also what
   * a skipped task returns (ILT-REQ-2).
   */
  async generateText(
    prompt: string,
    /** `lane`: `interactive` when a person waits on the result; `background` otherwise (TLANE-REQ-4). */
    opts?: { maxTokens?: number; systemPrompt?: string; lane?: TerosLane },
  ): Promise<string> {
    const client = await this.ensureClient()
    if (!client) {
      return ""
    }

    let generatedText = ""

    await client.streamMessage({
      messages: [
        {
          info: {
            id: "internal-generate",
            sessionID: "internal",
            role: "user",
            time: { created: Date.now() },
          },
          parts: [
            {
              type: "text",
              id: "part-1",
              sessionID: "internal",
              messageID: "internal-generate",
              text: prompt,
            },
          ],
        },
      ],
      maxTokens: opts?.maxTokens ?? DEFAULT_MAX_TOKENS,
      systemPrompt: opts?.systemPrompt,
      lane: opts?.lane ?? "background",
      callbacks: {
        onText: (chunk) => {
          generatedText += chunk
        },
      },
    })

    return generatedText.trim()
  }

  /**
   * Generate a summary of conversation messages
   * Used for compaction and context management
   */
  async generateSummary(
    messages: Array<{ role: string; text: string }>,
    maxLength: number = 500,
  ): Promise<string | null> {
    try {
      const client = await this.ensureClient()
      if (!client) {
        return null
      }

      const conversationContext = messages.map((m) => `${m.role}: ${m.text}`).join("\n")

      const prompt = `Summarize this conversation in ${maxLength} characters or less.
Focus on:
- Key decisions made
- Important information shared
- Action items or next steps
- Main topics discussed

Keep the same language as the conversation.

Conversation:
${conversationContext}`

      let generatedText = ""

      await client.streamMessage({
        messages: [
          {
            info: {
              id: "internal-summary",
              sessionID: "internal",
              role: "user",
              time: { created: Date.now() },
            },
            parts: [
              {
                type: "text",
                id: "part-1",
                sessionID: "internal",
                messageID: "internal-summary",
                text: prompt,
              },
            ],
          },
        ],
        maxTokens: 1000, // thinking models need headroom for reasoning + summary
        lane: "background", // TLANE-REQ-4
        callbacks: {
          onText: (chunk) => {
            generatedText += chunk
          },
        },
      })

      return generatedText.trim() || null
    } catch (error) {
      console.error("[InternalLLM] Error generating summary:", error)
      return null
    }
  }

  /**
   * Check if the service is available (client can be created)
   */
  async isAvailable(): Promise<boolean> {
    try {
      return (await this.ensureClient()) !== null
    } catch {
      return false
    }
  }

  /** @spec ILT-REQ-1 */
  get perPerson(): boolean {
    return this.edition !== "cloud"
  }

  /** @spec ILT-REQ-1 */
  forUser(userId: string | undefined): InternalLLMService {
    if (this.edition === "cloud" || !userId || userId === this.userId) return this
    return new InternalLLMService(this.db, this.providerService, { modelId: this.modelId, edition: this.edition, userId })
  }
}
