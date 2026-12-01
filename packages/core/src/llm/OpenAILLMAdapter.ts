/**
 * OpenAILLMAdapter - OpenAI implementation of ILLMClient
 *
 * This adapter converts between the MessageWithParts format
 * and OpenAI's API format, enabling provider-agnostic LLM usage.
 *
 * Architecture:
 * ConversationManager (uses MessageWithParts types)
 *   ↓
 * ILLMClient interface (generic)
 *   ↓
 * OpenAIAdapter (converts MessageWithParts ↔ OpenAI)
 *   ↓
 * OpenAI SDK
 */

import OpenAI from "openai"
import { LLMError } from "../errors/AgentError"
import { extractReasoningDelta } from "./reasoningDelta"
import { createLogger, log } from "../logger"
import type { FilePart, MessageWithParts, ToolStateCompleted } from "../session/types"
import {
  collectEmbeddedImages,
  DocumentExtractor,
  formatDocumentsAsText,
} from "./DocumentExtractor"
import type { ILLMClient, LLMResponse, StreamMessageOptions, ToolCall } from "./ILLMClient"
import { isContextLengthExceeded } from "./context-length-error"
import { ImagePipeline, type ProcessedImage } from "./ImagePipeline"
import { populateRateLimitContext } from "./rate-limit-context"
import { uncachedInputTokens } from "./usage-normalize"
import {
  buildOpenAIChatParams,
  recoverChatParams,
  recordParamRepair,
  type OpenAIChatCapabilities,
} from "./openai-model-capabilities"

export interface OpenAIConfig {
  apiKey: string
  /** Model string is required - no defaults */
  model: string
  defaultMaxTokens?: number
  /** Base URL for API (optional, for Azure or other OpenAI-compatible APIs) */
  baseUrl?: string
  /** Organization ID (optional) */
  organization?: string
  /**
   * Per-model transport overrides. Optional: core ships a measured default
   * matrix (openai-model-capabilities.ts) and the backend - which owns the
   * model catalog - may override any flag when the catalog knows better.
   */
  capabilities?: Partial<OpenAIChatCapabilities>
}

/**
 * OpenAI LLM Adapter
 *
 * Implements the generic ILLMClient interface using OpenAI's SDK.
 * Handles all format conversions between MessageWithParts and OpenAI formats.
 */
export class OpenAILLMAdapter implements ILLMClient {
  private client: OpenAI
  private defaultModel: string
  private defaultMaxTokens: number
  private logger = createLogger("OpenAILLM")
  private imagePipeline = new ImagePipeline()
  private documentExtractor = new DocumentExtractor()
  private capabilities?: Partial<OpenAIChatCapabilities>

  constructor(config: OpenAIConfig) {
    if (!config.model) {
      throw new Error("OpenAILLMAdapter: model is required - no defaults allowed")
    }
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseUrl,
      organization: config.organization,
    })
    this.defaultModel = config.model
    this.defaultMaxTokens = config.defaultMaxTokens || 8192
    this.capabilities = config.capabilities
  }

  /**
   * Main streaming method
   *
   * Converts MessageWithParts[] to OpenAI format,
   * streams the response, and calls callbacks for real-time updates.
   */
  async streamMessage(options: StreamMessageOptions): Promise<LLMResponse> {
    const { messages, tools, systemPrompt, model, temperature, maxTokens, signal, callbacks } =
      options

    // Convert messages to OpenAI format
    const openaiMessages = await this.convertMessages(messages, systemPrompt)

    // Convert tools to OpenAI format
    const openaiTools = tools?.map((tool) => ({
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema,
      },
    }))

    const maxTokensValue = maxTokens || this.defaultMaxTokens
    const modelName = model || this.defaultModel

    // Parameters come from the per-model capability table, NOT from a name
    // prefix. `startsWith("o")` used to be the whole rule, and it was wrong for
    // every GPT-5.4+ / 5.6 / 6 model: a hard 400 on the user's first message for
    // 12 of the 14 active catalog models. The measured matrix and the rationale
    // for each flag live in openai-model-capabilities.ts.
    const plan = buildOpenAIChatParams({
      model: modelName,
      temperature,
      maxTokens: maxTokensValue,
      hasTools: (openaiTools?.length ?? 0) > 0,
      capabilities: this.capabilities,
    })

    log.info("OpenAILLM", "Calling OpenAI API", {
      model: modelName,
      messageCount: openaiMessages.length,
      toolCount: openaiTools?.length || 0,
      maxTokens: maxTokensValue,
      // Log what is actually sent, not what we wished we sent: an omitted
      // temperature means "model default" (1), not 0.7.
      temperature: plan.params.temperature ?? "default",
      reasoningEffort: plan.params.reasoning_effort ?? "omitted",
    })

    for (const warning of plan.warnings) {
      log.warn("OpenAILLM", warning, { model: modelName })
    }

    try {
      if (plan.fatalError) {
        // A clear, actionable error beats a cryptic provider 400. Responses-only
        // models and the astra / 6.1-sol tools Catch-22 land here.
        throw new LLMError(
          "This model cannot be used for this request. Please pick a different model.",
          plan.fatalError,
          { model: modelName, toolCount: openaiTools?.length || 0 },
        )
      }

      const createParams: any = {
        model: modelName,
        messages: openaiMessages,
        tools: openaiTools?.length ? openaiTools : undefined,
        stream: true,
        // Without this, OpenAI streaming omits the final usage chunk, so
        // `chunk.usage` never arrives and the turn records 0 tokens / $0 / no
        // cache for direct-OpenAI (BYOK). Same class as the OpenAI-compatible
        // fix (63e1f031); this adapter had the identical gap.
        stream_options: { include_usage: true },
        ...plan.params,
      }

      const stream = (await this.createChatStream(createParams, signal, modelName)) as unknown as AsyncIterable<any>

      let hasToolCalls = false
      const toolCalls: Map<number, { id: string; name: string; arguments: string }> = new Map()
      let finishReason: string | null = null
      let totalInputTokens = 0
      let totalOutputTokens = 0
      let cachedReadTokens = 0

      // Process stream events
      for await (const chunk of stream) {
        // Usage arrives in the FINAL chunk, which per the OpenAI streaming spec
        // has an EMPTY `choices` array (every other chunk carries `usage:
        // null`). Read it BEFORE the choice guard — otherwise `if (!choice)
        // continue` skips the usage chunk and the turn records 0 tokens.
        if (chunk.usage) {
          totalInputTokens = chunk.usage.prompt_tokens || 0
          totalOutputTokens = chunk.usage.completion_tokens || 0
          // OpenAI auto-caches long prompts and reports the hit here (the
          // registry marks openai `auto`); read-if-present, honest 0 otherwise.
          cachedReadTokens = chunk.usage.prompt_tokens_details?.cached_tokens || 0
        }

        const choice = chunk.choices[0]
        if (!choice) continue

        const delta = choice.delta

        // Handle text content
        if (delta.content) {
          await callbacks?.onText?.(delta.content)
        }

        // Reasoning stream → onThinking so the turn's stall watchdog counts a
        // silent reasoning block as progress, not a frozen socket (TER-650).
        const reasoningChunk = extractReasoningDelta(delta)
        if (reasoningChunk) {
          await callbacks?.onThinking?.(reasoningChunk)
        }

        // Handle tool calls (streamed incrementally)
        if (delta.tool_calls) {
          for (const toolCallDelta of delta.tool_calls) {
            const index = toolCallDelta.index

            if (!toolCalls.has(index)) {
              toolCalls.set(index, {
                id: toolCallDelta.id || "",
                name: toolCallDelta.function?.name || "",
                arguments: "",
              })
            }

            const toolCall = toolCalls.get(index)!

            if (toolCallDelta.id) {
              toolCall.id = toolCallDelta.id
            }
            if (toolCallDelta.function?.name) {
              toolCall.name = toolCallDelta.function.name
            }
            if (toolCallDelta.function?.arguments) {
              toolCall.arguments += toolCallDelta.function.arguments
            }
            // Heartbeat: onToolCall only fires once the stream ends, so this is
            // the only progress signal while large tool args stream (TER-650).
            await callbacks?.onToolInputDelta?.(toolCallDelta.function?.arguments ?? "")
          }
        }

        // Capture finish reason
        if (choice.finish_reason) {
          finishReason = choice.finish_reason
        }
      }

      // Notify text end if we had any text
      await callbacks?.onTextEnd?.()

      // Process completed tool calls
      if (toolCalls.size > 0) {
        hasToolCalls = true
        for (const [_, tc] of toolCalls) {
          let parsedInput: Record<string, any> = {}
          try {
            parsedInput = JSON.parse(tc.arguments || "{}")
          } catch (e) {
            log.warn("OpenAILLM", "Failed to parse tool arguments", {
              toolName: tc.name,
              arguments: tc.arguments,
            })
          }

          const toolCall: ToolCall = {
            id: tc.id,
            name: tc.name,
            input: parsedInput,
          }

          await callbacks?.onToolCall?.(toolCall)
        }
      }

      // Determine stop reason
      let stopReason: LLMResponse["stopReason"] = "end_turn"
      if (hasToolCalls || finishReason === "tool_calls") {
        stopReason = "tool_calls"
      } else if (finishReason === "length") {
        stopReason = "max_tokens"
      }

      const usage = {
        // `prompt_tokens` includes cached_tokens (OpenAI spec) — normalize to
        // the canonical non-cached shape so cost isn't double-charged (A2.1).
        inputTokens: uncachedInputTokens(totalInputTokens, cachedReadTokens),
        outputTokens: totalOutputTokens,
        ...(cachedReadTokens > 0 ? { cacheReadInputTokens: cachedReadTokens } : {}),
      }

      // maxTokensSent (2026-09-24 silent-turn incident): the final value of
      // createParams.max_tokens / max_completion_tokens — see the matching
      // comment in OpenAICompatibleLLMAdapter for why both fields are logged.
      log.debug("OpenAILLM", "Response complete", {
        stopReason,
        maxTokensSent: createParams.max_completion_tokens,
        rawFinishReason: finishReason,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        model: model || this.defaultModel,
      })

      return {
        stopReason,
        usage,
        metadata: {
          provider: "openai",
          model: model || this.defaultModel,
          finishReason,
        },
      }
    } catch (error: any) {
      // Check if it's an abort
      if (signal?.aborted) {
        log.warn("OpenAILLM", "Request aborted by user")
        return {
          stopReason: "error",
          metadata: { error: "Aborted by user" },
        }
      }

      // Errors we raised ourselves (fatal capability mismatch) already carry a
      // precise, actionable technical message. Re-wrapping them as a generic
      // "cannot connect" error would throw that diagnosis away.
      if (error instanceof LLMError) {
        log.agentError("OpenAILLM", error)
        throw error
      }

      // Create structured error
      const llmError = this.createLLMError(error, {
        model: model || this.defaultModel,
        messageCount: openaiMessages.length,
        toolCount: openaiTools?.length || 0,
      })

      log.agentError("OpenAILLM", llmError)

      // Throw the structured error
      throw llmError
    }
  }

  /**
   * Open the chat completions stream, repairing ONE unsupported parameter if the
   * provider rejects it.
   *
   * The capability table above is measured, but a hardcoded table is precisely
   * what rotted last time (`startsWith("o")`). So when the API answers 400 with a
   * message we recognise, we fix the single offending parameter from the
   * provider's own words and retry once. A 400 happens inside `create()`, before
   * any chunk is emitted, so the retry cannot duplicate streamed text.
   *
   * Anything we do not recognise is rethrown untouched: masking an unknown
   * upstream error would be worse than the crash we are fixing.
   */
  private async createChatStream(params: any, signal?: AbortSignal, model?: string) {
    try {
      return await this.client.chat.completions.create(params, { signal })
    } catch (error: any) {
      const status = error?.status ?? error?.response?.status
      const message: string = error?.message || ""
      if (status !== 400) throw error

      const recovery = recoverChatParams(params, message)
      if (!recovery) throw error

      // NOT silent, on purpose. An adapter that self-heals without telling anyone
      // hides exactly the drift this fix exists to surface: a model whose real
      // behaviour no longer matches the capability table is repaired on every
      // request and, if nobody logs it, the table never gets corrected and we pay
      // a wasted round-trip forever. So: warn with the concrete before/after, and
      // bump an aggregate counter that can be alerted on.
      if (model) recordParamRepair(model, recovery.signature)
      log.warn("OpenAILLM", `Repaired unsupported parameter, retrying once: ${recovery.diagnosis}`, {
        model,
        signature: recovery.signature,
        parameter: recovery.parameter,
        before: recovery.before ?? "(absent)",
        after: recovery.after ?? "(absent)",
        note: "recurring repairs for one model mean its capability table entry is wrong",
      })

      const sent: any = { ...recovery.params }
      // `max_completion_tokens` must survive the repair, and never travel with
      // the retired `max_tokens` name of the same value.
      return await this.client.chat.completions.create(sent, { signal })
    }
  }

  /**
   * Convert MessageWithParts[] to OpenAI messages format
   *
   * MessageWithParts format:
   * - MessageWithParts { info: Message, parts: Part[] }
   * - Each part has a type (text, tool, file, etc.)
   *
   * OpenAI format:
   * - { role: 'system' | 'user' | 'assistant' | 'tool', content: string | [...] }
   * - Tool calls in assistant messages, tool results as separate 'tool' role messages
   */
  private async convertMessages(
    messages: MessageWithParts[],
    systemPrompt?: string,
  ): Promise<OpenAI.ChatCompletionMessageParam[]> {
    const openaiMessages: OpenAI.ChatCompletionMessageParam[] = []

    // Add system prompt if provided
    if (systemPrompt) {
      openaiMessages.push({
        role: "system",
        content: systemPrompt,
      })
    }

    for (const msg of messages) {
      const role = msg.info.role === "user" ? "user" : "assistant"

      // Collect text content
      const textParts: string[] = []
      const toolCalls: OpenAI.ChatCompletionMessageToolCall[] = []
      // Tool results may have image attachments - track them for post-processing
      const toolResults: {
        tool_call_id: string
        content: string
        imageAttachments?: FilePart[]
      }[] = []

      // Collect image file parts for user messages and process them
      const imageParts = msg.parts.filter(
        (p): p is FilePart => p.type === "file" && p.mime?.startsWith("image/") && role === "user",
      )
      let processedImages: Map<string, ProcessedImage> = new Map()
      if (imageParts.length > 0) {
        processedImages = (await this.imagePipeline.prepareImages(this.defaultModel, imageParts, "openai", "user message")).images
      }

      // Extract text + embedded images from non-image documents (PPTX/DOCX/XLSX/ODT/PDF/RTF/plain text)
      const documentParts = msg.parts.filter(
        (p): p is FilePart =>
          p.type === "file" &&
          !p.mime?.startsWith("image/") &&
          DocumentExtractor.supportsDocument(p.mime) &&
          role === "user",
      )
      let extractedDocumentText: string | null = null
      const documentEmbeddedImages: ProcessedImage[] = []
      if (documentParts.length > 0) {
        try {
          const extracted = await this.documentExtractor.extractDocuments(documentParts)
          extractedDocumentText = formatDocumentsAsText(extracted)
          const flat = collectEmbeddedImages(extracted)
          if (flat.length > 0 && this.imagePipeline.supportsVision('openai', this.defaultModel)) {
            for (const img of flat) {
              const processed = await this.imagePipeline.processBuffer(
                img.buffer,
                img.mimeType,
                "openai",
              )
              if (processed) documentEmbeddedImages.push(processed)
            }
          } else if (flat.length > 0) {
            this.imagePipeline.reportDroppedImages('openai', this.defaultModel, flat.length, 'embedded document images')
          }
        } catch (error: any) {
          log.error("OpenAILLM", "Failed to extract documents for message", undefined, {
            reason: error.message,
          })
        }
      }

      // Collect image attachments from tool results for batch processing
      const toolResultImageParts: FilePart[] = []

      // Convert each part
      for (const part of msg.parts) {
        if (part.type === "text") {
          textParts.push(part.text)
        } else if (part.type === "tool") {
          if (
            role === "assistant" &&
            (part.state.status === "completed" || part.state.status === "error")
          ) {
            // Add tool call to assistant message
            toolCalls.push({
              id: part.callID,
              type: "function",
              function: {
                name: part.tool,
                arguments: JSON.stringify(part.state.input || {}),
              },
            })

            // Add tool result
            if (part.state.status === "completed") {
              const attachments = (part.state as ToolStateCompleted).attachments
              const imageAttachments = attachments?.filter(
                (a): a is FilePart => a.type === "file" && a.mime?.startsWith("image/"),
              )
              if (imageAttachments && imageAttachments.length > 0) {
                toolResultImageParts.push(...imageAttachments)
              }
              toolResults.push({
                tool_call_id: part.callID,
                content: part.state.output || "",
                imageAttachments,
              })
            } else {
              toolResults.push({
                tool_call_id: part.callID,
                content: `Error: ${part.state.error || "Unknown error"}`,
              })
            }
          } else if (role === "user") {
            // User messages with tool results
            if (part.state.status === "completed") {
              const attachments = (part.state as ToolStateCompleted).attachments
              const imageAttachments = attachments?.filter(
                (a): a is FilePart => a.type === "file" && a.mime?.startsWith("image/"),
              )
              if (imageAttachments && imageAttachments.length > 0) {
                toolResultImageParts.push(...imageAttachments)
              }
              toolResults.push({
                tool_call_id: part.callID,
                content: part.state.output || "",
                imageAttachments,
              })
            } else if (part.state.status === "error") {
              toolResults.push({
                tool_call_id: part.callID,
                content: `Error: ${part.state.error || "Unknown error"}`,
              })
            }
          }
          // Skip pending/running tools - they don't have results yet
        }
        // Image file parts are handled separately below
      }

      // Process tool result images through the pipeline
      let processedToolResultImages: Map<string, ProcessedImage> = new Map()
      if (toolResultImageParts.length > 0) {
        processedToolResultImages = (await this.imagePipeline.prepareImages(this.defaultModel, toolResultImageParts, "openai", "tool result")).images
      }

      // Add the main message
      if (role === "assistant") {
        if (toolCalls.length > 0) {
          // Assistant message with tool calls
          openaiMessages.push({
            role: "assistant",
            content: textParts.join("\n") || null,
            tool_calls: toolCalls,
          })

          // Add tool results as separate 'tool' role messages
          for (const result of toolResults) {
            openaiMessages.push({
              role: "tool",
              tool_call_id: result.tool_call_id,
              content: result.content,
            })
            // If tool result has image attachments, add a user message with the images
            if (result.imageAttachments && result.imageAttachments.length > 0) {
              const imageContentParts: any[] = []
              for (const img of result.imageAttachments) {
                const processed = processedToolResultImages.get(img.url)
                if (processed) {
                  imageContentParts.push({
                    type: "image_url",
                    image_url: { url: `data:${processed.mimeType};base64,${processed.base64}` },
                  })
                }
              }
              if (imageContentParts.length > 0) {
                openaiMessages.push({
                  role: "user",
                  content: imageContentParts,
                })
              }
            }
          }
        } else if (textParts.length > 0) {
          // Simple text message
          openaiMessages.push({
            role: "assistant",
            content: textParts.join("\n"),
          })
        }
      } else {
        // User message - may include text, images, and tool results
        // Tool results go as separate 'tool' role messages first
        for (const result of toolResults) {
          openaiMessages.push({
            role: "tool",
            tool_call_id: result.tool_call_id,
            content: result.content,
          })
          // If tool result has image attachments, add a user message with the images
          if (result.imageAttachments && result.imageAttachments.length > 0) {
            const imageContentParts: any[] = []
            for (const img of result.imageAttachments) {
              const processed = processedToolResultImages.get(img.url)
              if (processed) {
                imageContentParts.push({
                  type: "image_url",
                  image_url: { url: `data:${processed.mimeType};base64,${processed.base64}` },
                })
              }
            }
            if (imageContentParts.length > 0) {
              openaiMessages.push({
                role: "user",
                content: imageContentParts,
              })
            }
          }
        }

        // Build content array with text and images
        // Documents (PPTX/DOCX/...) are prepended as a separate text block before user prose.
        // Images embedded inside those documents follow the text.
        const contentParts: any[] = []
        if (extractedDocumentText) {
          contentParts.push({ type: "text", text: extractedDocumentText })
        }
        for (const processed of documentEmbeddedImages) {
          contentParts.push({
            type: "image_url",
            image_url: { url: `data:${processed.mimeType};base64,${processed.base64}` },
          })
        }
        if (textParts.length > 0) {
          contentParts.push({ type: "text", text: textParts.join("\n") })
        }
        for (const part of imageParts) {
          const processed = processedImages.get(part.url)
          if (processed) {
            contentParts.push({
              type: "image_url",
              image_url: { url: `data:${processed.mimeType};base64,${processed.base64}` },
            })
          }
        }

        if (contentParts.length > 0) {
          openaiMessages.push({ role: "user", content: contentParts })
        }
      }
    }

    return openaiMessages
  }

  /**
   * Create a structured LLM error from OpenAI error
   */
  private createLLMError(error: any, context: Record<string, any>): LLMError {
    // OpenAI SDK errors have specific structures
    if (error instanceof OpenAI.APIError) {
      const status = error.status

      if (status === 401) {
        return new LLMError(
          "Configuration error. Verify your OpenAI API key.",
          `OpenAI authentication failed: ${error.message}`,
          context,
          error,
        )
      }

      if (status === 429) {
        // Populate rate-limit context so the frontend RateLimitWidget can render
        // a countdown. `error.headers` is a native Headers instance (fetch-based
        // SDK), so the helper reads `retry-after` via `.get()` — see TER-512.
        const rateLimit = populateRateLimitContext(error.headers, "OpenAI")
        return new LLMError(
          "The service is very busy. Please try again in a few seconds.",
          `OpenAI rate limit exceeded: ${error.message}`,
          { ...context, ...rateLimit },
          error,
        )
      }

      if (status === 500 || status === 502 || status === 503) {
        return new LLMError(
          "OpenAI service is temporarily unavailable.",
          `OpenAI service unavailable: ${error.message}`,
          context,
          error,
        )
      }

      if (status === 400 || status === 413) {
        // Flag context-length overflow structurally so recovery fires without
        // relying on luck-of-wording downstream. CTX-007.
        const isOverflow = isContextLengthExceeded(status, error.message, error.code)
        return new LLMError(
          isOverflow
            ? "The conversation is too long. Attempting to summarize..."
            : "There was a problem with the request to OpenAI.",
          `OpenAI request error: ${error.message}`,
          { ...context, isContextLengthError: isOverflow },
          error,
        )
      }
    }

    // Generic error
    return new LLMError(
      "No puedo conectar con OpenAI. Intenta de nuevo en unos segundos.",
      `OpenAI error: ${error.message || "Unknown error"}`,
      context,
      error instanceof Error ? error : undefined,
    )
  }

  getProviderInfo() {
    return {
      name: "OpenAI",
      model: this.defaultModel,
      capabilities: {
        streaming: true,
        tools: true,
        thinking: false, // OpenAI o-series has reasoning but different from Claude's extended thinking
        vision: this.imagePipeline.supportsVision('openai', this.defaultModel),
      },
    }
  }
}

/**
 * OpenAI Models Reference (2025)
 *
 * Flagship models:
 * - gpt-5.2: Latest flagship for advanced reasoning and coding
 * - gpt-5.1, gpt-5: Earlier GPT-5 family members
 *
 * O-series (reasoning focused):
 * - o3, o3-pro: Strong multimodal reasoning, o3-pro has extended reasoning time
 * - o4-mini: High-volume reasoning, cost-efficient
 *
 * GPT-4.x series:
 * - gpt-4.1: Recommended for coding and precise instruction following
 * - gpt-4.1-mini: Cost-efficient variant
 * - gpt-4o: Multimodal with image capabilities (legacy, migrating to 4.1/5.x)
 *
 * Deprecated:
 * - gpt-4.5-preview: Deprecated, migrate to gpt-4.1
 * - gpt-4, gpt-4-turbo: Largely retired
 * - gpt-3.5-turbo: Legacy
 *
 * Check https://platform.openai.com/docs/models for current availability
 */
