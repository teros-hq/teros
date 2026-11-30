import { describe, expect, it } from "vitest"
import {
  fallbackLevel,
  formatCount,
  formatMs,
  formatPct,
  modelLabel,
  saturationLevel,
  worseLevel,
} from "./format"

describe("format — level helpers", () => {
  it("worseLevel picks the more severe (critical > warn > ok)", () => {
    expect(worseLevel("ok", "warn")).toBe("warn")
    expect(worseLevel("warn", "ok")).toBe("warn")
    expect(worseLevel("warn", "critical")).toBe("critical")
    expect(worseLevel("ok", "ok")).toBe("ok")
  })

  it("rate levels treat a non-finite rate as ok (no NaN colour)", () => {
    expect(saturationLevel(Number.NaN)).toBe("ok")
    expect(fallbackLevel(Number.POSITIVE_INFINITY)).toBe("ok")
  })
})

describe("format — formatters", () => {
  it("formatMs: ms under 1s, seconds above", () => {
    expect(formatMs(820)).toBe("820ms")
    expect(formatMs(3400)).toBe("3.40s")
    expect(formatMs(12100)).toBe("12.1s")
    expect(formatMs(Number.NaN)).toBe("—")
  })

  it("formatPct: one decimal under 10%, none above", () => {
    expect(formatPct(0.034)).toBe("3.4%")
    expect(formatPct(0.5)).toBe("50%")
    expect(formatPct(Number.NaN)).toBe("—")
  })

  it("formatCount: thousands separators", () => {
    expect(formatCount(1234567)).toBe("1,234,567")
  })

  it("modelLabel: drops provider path prefix and truncates", () => {
    expect(modelLabel("fireworks", "accounts/fireworks/models/kimi-k2p6", 40)).toBe(
      "fireworks·kimi-k2p6",
    )
    expect(modelLabel("together", "moonshotai/kimi-k2.6", 40)).toBe("together·kimi-k2.6")
    expect(modelLabel("fireworks", "a-very-long-model-name-indeed", 16)).toHaveLength(16)
  })
})
