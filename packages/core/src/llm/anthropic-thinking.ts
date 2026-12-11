/**
 * Extended-thinking request parameters for the Anthropic adapters
 * (AnthropicLLMAdapter). The subscription OAuth adapter that used to share it was removed (PCRED-REQ-4).
 *
 * Why this exists: both adapters advertised `thinking: true` and rendered
 * `thinking_delta` events, but never sent `thinking` in the request body, so the
 * capability was never used. Thinking is OFF unless a positive budget is given.
 *
 * API rules enforced here BEFORE the request leaves (so a bad config never
 * reaches the provider as a 400):
 *  - budget_tokens >= 1024 and < max_tokens
 *  - temperature must be 1 (or unset) when thinking is enabled
 *  - when thinking is enabled in a tool loop, the assistant turn carrying
 *    `tool_use` must start with its signed `thinking` block. Teros does not
 *    persist thinking blocks/signatures in session history, so thinking is only
 *    requested on a request whose last message is a plain user turn (first
 *    step of a turn), never on tool-result continuation steps.
 */
import { log } from '../logger'

export const MIN_THINKING_BUDGET = 1024
/** Minimum room left for the visible answer after the thinking budget. */
export const MIN_ANSWER_TOKENS = 1024

export interface ThinkingResolution {
  /** Value for the request body `thinking` field, or undefined (thinking off). */
  thinking?: { type: 'enabled'; budget_tokens: number }
  /** Effective temperature for the request body. Forced to 1 when thinking is on. */
  temperature: number
  /** Why thinking was requested but not applied (undefined when applied or not requested). */
  skippedReason?: string
}

function lastMessageIsPlainUserTurn(messages: Array<{ role: string; content: unknown }>): boolean {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'user') return false
  if (!Array.isArray(last.content)) return true
  return !last.content.some((b) => (b as { type?: string })?.type === 'tool_result')
}

export function resolveThinking(params: {
  /** Per-request budget; falls back to adapterDefault. 0/undefined = off. */
  requestedBudget?: number
  adapterDefault?: number
  maxTokens: number
  /** Caller temperature (already defaulted by the adapter). */
  temperature: number
  messages: Array<{ role: string; content: unknown }>
  module: string
}): ThinkingResolution {
  const budget = params.requestedBudget ?? params.adapterDefault ?? 0
  if (!Number.isFinite(budget) || budget <= 0) return { temperature: params.temperature }

  const skip = (reason: string): ThinkingResolution => {
    log.warn(params.module, `Extended thinking requested but not applied: ${reason}`, {
      requestedBudget: budget,
      maxTokens: params.maxTokens,
    })
    return { temperature: params.temperature, skippedReason: reason }
  }

  if (!lastMessageIsPlainUserTurn(params.messages)) {
    // Debug-level: this is the expected path on every tool-loop continuation.
    return { temperature: params.temperature, skippedReason: 'tool-loop continuation (no persisted thinking blocks)' }
  }

  let effective = Math.floor(budget)
  if (effective >= params.maxTokens) {
    effective = params.maxTokens - MIN_ANSWER_TOKENS
    log.warn(params.module, 'thinking budget >= max_tokens; clamped', {
      requestedBudget: budget,
      maxTokens: params.maxTokens,
      effectiveBudget: effective,
    })
  }
  if (effective < MIN_THINKING_BUDGET) {
    return skip(`budget ${effective} below API minimum ${MIN_THINKING_BUDGET} (max_tokens=${params.maxTokens})`)
  }

  return { thinking: { type: 'enabled', budget_tokens: effective }, temperature: 1 }
}
