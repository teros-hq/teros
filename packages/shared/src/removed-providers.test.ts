import { describe, expect, it } from "bun:test"
import {
  ANTHROPIC_OAUTH_REMOVED_MESSAGE,
  isRemovedProviderType,
  OPENAI_CODEX_OAUTH_REMOVED_MESSAGE,
  REMOVED_ANTHROPIC_OAUTH_TYPE,
  REMOVED_OPENAI_CODEX_OAUTH_TYPE,
  resolveProvider,
  resolveRetention,
} from "./index"

describe("removed Claude subscription provider", () => {
  it("[PCRED-AC-3] a leftover type is recognized, labeled, and still unpriced", () => {
    expect(isRemovedProviderType(REMOVED_ANTHROPIC_OAUTH_TYPE)).toBe(true)
    expect(isRemovedProviderType("anthropic")).toBe(false)
    expect(ANTHROPIC_OAUTH_REMOVED_MESSAGE).toMatch(/API key/)
    const meta = resolveProvider(REMOVED_ANTHROPIC_OAUTH_TYPE)
    expect(meta.label).toMatch(/removed/)
    expect(meta.billing).toBe("subscription")
    expect(resolveRetention(REMOVED_ANTHROPIC_OAUTH_TYPE).noticeSlug).toBe("anthropicConsumer")
  })

  it("[PCRED-AC-5] a leftover Codex type is recognized, labeled, and still unpriced", () => {
    expect(isRemovedProviderType(REMOVED_OPENAI_CODEX_OAUTH_TYPE)).toBe(true)
    expect(isRemovedProviderType("openai")).toBe(false)
    expect(OPENAI_CODEX_OAUTH_REMOVED_MESSAGE).toMatch(/API key/)
    const meta = resolveProvider(REMOVED_OPENAI_CODEX_OAUTH_TYPE)
    expect(meta.label).toMatch(/removed/)
    expect(meta.billing).toBe("subscription")
    expect(resolveProvider("codex-oauth").id).toBe(REMOVED_OPENAI_CODEX_OAUTH_TYPE)
    expect(resolveRetention(REMOVED_OPENAI_CODEX_OAUTH_TYPE).noticeSlug).toBe("openaiConsumer")
  })
})
