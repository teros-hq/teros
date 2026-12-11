import { describe, expect, it } from "vitest"
import {
  formatCompact,
  formatCost,
  formatDate,
  formatRelative,
  lastAccessSortValue,
} from "./usersModel"

describe("formatRelative", () => {
  it("buckets the age into compact tokens", () => {
    expect(formatRelative()).toBe("—")
    expect(formatRelative("nonsense")).toBe("—")
    expect(formatRelative(new Date(Date.now() - 10_000).toISOString())).toBe("now")
    expect(formatRelative(new Date(Date.now() - 30 * 60_000).toISOString())).toBe("30m")
    expect(formatRelative(new Date(Date.now() - 5 * 3_600_000).toISOString())).toBe("5h")
    expect(formatRelative(new Date(Date.now() - 2 * 86_400_000).toISOString())).toBe("2d")
  })

  it("falls back to an absolute date past 30 days", () => {
    expect(formatRelative("2020-06-15T12:00:00Z")).toBe("15 Jun 2020")
  })
})

describe("formatCost / formatCompact", () => {
  it("formatCost is USD with up to 2 decimals; dash on non-finite", () => {
    expect(formatCost(0)).toBe("$0.00")
    expect(formatCost(12.5)).toBe("$12.50")
    expect(formatCost(1234.5)).toBe("$1,234.50")
    expect(formatCost(null)).toBe("—")
    expect(formatCost(undefined)).toBe("—")
    expect(formatCost(Number.NaN)).toBe("—")
  })

  it("formatCompact abbreviates large integers; dash on non-finite", () => {
    expect(formatCompact(950)).toBe("950")
    expect(formatCompact(12_300)).toBe("12.3K")
    expect(formatCompact(1_234_567)).toBe("1.2M")
    expect(formatCompact(Number.NaN)).toBe("—")
  })
})

describe("formatDate / lastAccessSortValue", () => {
  it("formatDate is en-GB short, dash on missing/invalid", () => {
    expect(formatDate("2020-06-15T12:00:00Z")).toBe("15 Jun 2020")
    expect(formatDate()).toBe("—")
    expect(formatDate("nope")).toBe("—")
  })

  it("lastAccessSortValue is epoch ms, 0 for missing/invalid (sorts oldest)", () => {
    expect(lastAccessSortValue("2020-06-15T12:00:00Z")).toBe(Date.parse("2020-06-15T12:00:00Z"))
    expect(lastAccessSortValue()).toBe(0)
    expect(lastAccessSortValue("nope")).toBe(0)
  })
})
