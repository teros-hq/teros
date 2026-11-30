import { describe, expect, it } from "bun:test"
import { uncachedInputTokens } from "./usage-normalize"

describe("uncachedInputTokens (A2.1 — boundary normalization)", () => {
  it("subtracts cached tokens from the include-cached prompt count", () => {
    expect(uncachedInputTokens(100, 30)).toBe(70)
    expect(uncachedInputTokens(100, 64)).toBe(36)
  })

  it("returns the full prompt count when nothing is cached", () => {
    expect(uncachedInputTokens(100, 0)).toBe(100)
  })

  it("returns 0 for a 100% cache-hit prompt (not negative)", () => {
    expect(uncachedInputTokens(100, 100)).toBe(0)
  })

  it("clamps to 0 if the provider ever reports cached > prompt (defensive)", () => {
    expect(uncachedInputTokens(50, 80)).toBe(0)
  })

  it("preserves the full prompt size via inputTokens + cached", () => {
    const prompt = 1000
    const cached = 900
    const input = uncachedInputTokens(prompt, cached)
    expect(input + cached).toBe(prompt)
  })
})
