import { describe, expect, it } from "bun:test"
import type { ModelDefinition } from "../../src/models/types"
import {
  adoptionAdvice,
  buildReport,
  daysUntil,
  isNonChat,
  matchUpstream,
  parseArgs,
  renderTable,
  stripSnapshotSuffix,
  toDateOnly,
  type UpstreamModel,
} from "../../src/scripts/sync-provider-models"

/** Fixed clock — the report must not depend on the wall clock. */
const NOW = new Date("2026-11-14T00:00:00.000Z")

function makeModel(overrides: Partial<ModelDefinition> = {}): ModelDefinition {
  return {
    modelId: "claude-sonnet-4-5",
    provider: "anthropic",
    name: "Claude Sonnet 4.5",
    modelString: "claude-sonnet-4-5-20250929",
    capabilities: { streaming: true, tools: true, vision: true, thinking: true },
    context: { maxTokens: 200000, maxOutputTokens: 64000 },
    defaults: { temperature: 0.7, maxTokens: 8192 },
    reservations: { systemPrompt: 4000, memory: 8000, output: 8192 },
    compaction: { triggerAt: 150000, targetSize: 100000, protectRecent: 20000 },
    status: "active",
    ...overrides,
  }
}

function makeUpstream(id: string, overrides: Partial<UpstreamModel> = {}): UpstreamModel {
  return { id, ...overrides }
}

function upstreamOf(...models: UpstreamModel[]): UpstreamModel[] {
  return models
}

describe("stripSnapshotSuffix", () => {
  it("strips an Anthropic 8-digit snapshot", () => {
    expect(stripSnapshotSuffix("claude-sonnet-4-5-20250929")).toBe("claude-sonnet-4-5")
  })

  it("strips an OpenAI ISO-dated snapshot", () => {
    expect(stripSnapshotSuffix("gpt-5.4-2026-03-05")).toBe("gpt-5.4")
  })

  it("leaves an undated alias alone", () => {
    expect(stripSnapshotSuffix("gpt-6-sol")).toBe("gpt-6-sol")
  })
})

describe("toDateOnly", () => {
  it("trims an ISO datetime to a date", () => {
    expect(toDateOnly("2026-11-30T17:00:00Z")).toBe("2026-11-30")
  })

  it("returns undefined for null/empty/garbage", () => {
    expect(toDateOnly(null)).toBeUndefined()
    expect(toDateOnly("  ")).toBeUndefined()
    expect(toDateOnly("not a date")).toBeUndefined()
  })
})

describe("daysUntil", () => {
  it("counts whole days from today", () => {
    expect(daysUntil("2026-11-30", NOW)).toBe(16)
  })

  it("returns 0 for today and negatives for the past", () => {
    expect(daysUntil("2026-11-14", NOW)).toBe(0)
    expect(daysUntil("2026-11-01", NOW)).toBe(-13)
  })

  it("returns null when there is no date", () => {
    expect(daysUntil(undefined, NOW)).toBeNull()
  })
})

describe("matchUpstream", () => {
  it("matches the exact modelString first", () => {
    const upstream = upstreamOf(
      makeUpstream("claude-sonnet-4-5-20250929"),
      makeUpstream("claude-sonnet-4-5"),
    )
    const match = matchUpstream(makeModel(), upstream)
    expect(match?.model.id).toBe("claude-sonnet-4-5-20250929")
    expect(match?.matchedBy).toBe("modelString")
  })

  it("falls back to snapshot-insensitive matching, preferring the undated alias", () => {
    const upstream = upstreamOf(
      makeUpstream("claude-sonnet-4-5-20250929"),
      makeUpstream("claude-sonnet-4-5"),
    )
    const match = matchUpstream(
      makeModel({ modelString: "claude-sonnet-4-5-20990101" }),
      upstream,
    )
    expect(match?.model.id).toBe("claude-sonnet-4-5")
    expect(match?.matchedBy).toBe("snapshot")
  })

  it("returns null for a model upstream no longer lists", () => {
    expect(matchUpstream(makeModel({ modelString: "o3-pro" }), upstreamOf())).toBeNull()
  })
})

describe("isNonChat", () => {
  it("filters the non-chat OpenAI families", () => {
    for (const id of [
      "text-embedding-3-large",
      "tts-1",
      "gpt-4o-mini-tts",
      "gpt-4o-mini-tts-2025-12-15",
      "whisper-1",
      "gpt-image-2",
      "gpt-realtime-2",
      "gpt-4o-mini-transcribe-diarize",
    ]) {
      expect(isNonChat("openai", id)).toBe(true)
    }
  })

  it("keeps chat ids", () => {
    expect(isNonChat("openai", "gpt-5.4")).toBe(false)
    expect(isNonChat("openai", "o3")).toBe(false)
  })

  it("never filters anything for anthropic", () => {
    expect(isNonChat("anthropic", "claude-sonnet-5")).toBe(false)
  })
})

describe("adoptionAdvice", () => {
  it("warns that a Responses-API-only id is not a drop-in catalog entry", () => {
    const advice = adoptionAdvice("openai", makeUpstream("gpt-5.2-pro"), NOW, 90)
    expect(advice).toContain("do not add")
    expect(advice).toContain("Responses-API only")
  })

  it("warns off a model that retires inside the window", () => {
    const advice = adoptionAdvice(
      "openai",
      makeUpstream("gpt-5", { retiresAt: "2026-12-11" }),
      NOW,
      90,
    )
    expect(advice).toBe("deprioritise — retires in 27d")
  })

  it("warns off a model whose shutdown date already passed", () => {
    expect(
      adoptionAdvice("openai", makeUpstream("o4-mini", { retiresAt: "2026-10-23" }), NOW, 90),
    ).toBe("do not add — already past its shutdown date")
  })

  it("stays quiet for a healthy model far from retirement", () => {
    expect(adoptionAdvice("openai", makeUpstream("gpt-6-sol"), NOW, 90)).toBeUndefined()
    expect(
      adoptionAdvice("openai", makeUpstream("gpt-4.1", { retiresAt: "2027-01-14" }), NOW, 30),
    ).toBeUndefined()
  })

  it("is surfaced on the row but never drops it from the report", () => {
    const report = buildReport(
      "openai",
      [],
      upstreamOf(
        makeUpstream("chat-latest"),
        makeUpstream("gpt-5", { retiresAt: "2026-12-11" }),
        makeUpstream("gpt-6-sol"),
      ),
      { now: NOW },
    )
    expect(report.onlyUpstream).toHaveLength(3)
    const advice = Object.fromEntries(
      report.onlyUpstream.map((row) => [row.id, row.advice]),
    )
    expect(advice["chat-latest"]).toContain("do not add")
    expect(advice["gpt-5"]).toContain("deprioritise")
    expect(advice["gpt-6-sol"]).toBeUndefined()
  })
})

describe("buildReport", () => {
  it("reports an in-sync catalog as clean", () => {
    const report = buildReport(
      "anthropic",
      [makeModel()],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929", {
          maxInputTokens: 200000,
          maxOutputTokens: 64000,
          vision: true,
          thinking: true,
          lifecycle: "active",
        }),
      ),
      { now: NOW },
    )
    expect(report.onlyInCatalog).toHaveLength(0)
    expect(report.onlyUpstream).toHaveLength(0)
    expect(report.contextDrift).toHaveLength(0)
    expect(report.capabilityDrift).toHaveLength(0)
    expect(report.lifecycle[0]?.warnings).toHaveLength(0)
  })

  it("(a) flags a catalog entry upstream no longer lists", () => {
    const report = buildReport("openai", [makeModel({ provider: "openai", modelString: "o3-pro" })], [], {
      now: NOW,
    })
    expect(report.onlyInCatalog).toEqual([
      { modelId: "claude-sonnet-4-5", modelString: "o3-pro", status: "active" },
    ])
  })

  it("(b) flags an upstream model the catalog lacks, deduped against its dated snapshot", () => {
    const report = buildReport(
      "anthropic",
      [makeModel()],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929"),
        makeUpstream("claude-haiku-5-5"),
        makeUpstream("claude-haiku-5-5-20990101"),
      ),
      { now: NOW },
    )
    expect(report.onlyUpstream.map((row) => row.id)).toEqual(["claude-haiku-5-5"])
  })

  it("(b) hides non-chat ids unless --all-upstream", () => {
    const upstream = upstreamOf(makeUpstream("text-embedding-3-large"))
    const filtered = buildReport("openai", [], upstream, { now: NOW })
    expect(filtered.onlyUpstream).toHaveLength(0)
    expect(filtered.ignoredNonChat).toBe(1)

    const all = buildReport("openai", [], upstream, { now: NOW, allUpstream: true })
    expect(all.onlyUpstream.map((row) => row.id)).toEqual(["text-embedding-3-large"])
  })

  it("(c) reports both context fields when they differ", () => {
    const report = buildReport(
      "anthropic",
      [makeModel()],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929", { maxInputTokens: 1000000, maxOutputTokens: 128000 }),
      ),
      { now: NOW },
    )
    expect(report.contextDrift.map((row) => row.field)).toEqual([
      "context.maxTokens",
      "context.maxOutputTokens",
    ])
    expect(report.contextDrift[0]?.upstream).toBe(1000000)
  })

  it("(c) never invents a limit upstream does not publish", () => {
    const report = buildReport("openai", [makeModel({ provider: "openai", modelString: "gpt-5.4" })], upstreamOf(makeUpstream("gpt-5.4")), {
      now: NOW,
    })
    expect(report.contextDrift).toHaveLength(0)
    expect(report.capabilityDrift).toHaveLength(0)
  })

  it("(d) reports a capability mismatch", () => {
    const report = buildReport(
      "anthropic",
      [makeModel()],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929", { vision: false, thinking: false }),
      ),
      { now: NOW },
    )
    expect(report.capabilityDrift.map((row) => [row.field, row.ours, row.upstream])).toEqual([
      ["capabilities.vision", true, false],
      ["capabilities.thinking", true, false],
    ])
  })

  it("surfaces lifecycle, deprecated_at and retires_at from upstream", () => {
    const report = buildReport(
      "anthropic",
      [makeModel()],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929", {
          lifecycle: "deprecated",
          deprecatedAt: "2026-09-30",
          retiresAt: "2026-11-30",
        }),
      ),
      { now: NOW },
    )
    const row = report.lifecycle[0]
    expect(row?.lifecycle).toBe("deprecated")
    expect(row?.deprecatedAt).toBe("2026-09-30")
    expect(row?.retiresAt).toBe("2026-11-30")
    expect(row?.warnings).toContain("upstream deprecated, catalog active")
    expect(row?.warnings).toContain("retiresAt missing in catalog")
    expect(row?.warnings).toContain("retires in 16d")
    expect(report.upcomingRetirements).toHaveLength(1)
  })

  it("maps OpenAI shutdown_date onto retires_at and flags a mismatch", () => {
    const report = buildReport(
      "openai",
      [
        makeModel({
          provider: "openai",
          modelId: "gpt-5-mini",
          modelString: "gpt-5-mini",
          retiresAt: "2027-01-01",
        }),
      ],
      upstreamOf(makeUpstream("gpt-5-mini", { retiresAt: "2026-12-11" })),
      { now: NOW },
    )
    const row = report.lifecycle[0]
    expect(row?.retiresAt).toBe("2026-12-11")
    expect(row?.ourRetiresAt).toBe("2027-01-01")
    expect(row?.warnings).toContain("catalog retiresAt is 2027-01-01")
    expect(row?.warnings).toContain("retires in 27d")
  })

  it("leaves retirements outside the window out of the upcoming list", () => {
    const report = buildReport(
      "openai",
      [makeModel({ provider: "openai", modelString: "gpt-4.1", modelId: "gpt-4.1" })],
      upstreamOf(makeUpstream("gpt-4.1", { retiresAt: "2027-01-14" })),
      { now: NOW, upcomingDays: 30 },
    )
    expect(report.lifecycle[0]?.retiresAt).toBe("2027-01-14")
    expect(report.upcomingRetirements).toHaveLength(0)
  })

  it("only diffs models of the requested provider", () => {
    const report = buildReport(
      "anthropic",
      [makeModel(), makeModel({ provider: "openai", modelId: "gpt-5.4", modelString: "gpt-5.4" })],
      upstreamOf(),
      { now: NOW },
    )
    expect(report.catalogCount).toBe(1)
    expect(report.onlyInCatalog.map((row) => row.modelId)).toEqual(["claude-sonnet-4-5"])
  })

  it("does not report an undated alias as missing when upstream only lists its dated snapshot", () => {
    // Regression: Anthropic serves `claude-sonnet-4-5-20250929` while a catalog entry
    // may hold the undated alias `claude-sonnet-4-5`. Comparing raw ids would fill
    // category (a) with false positives and make the report useless.
    const report = buildReport(
      "anthropic",
      [
        makeModel({ modelId: "claude-sonnet-4-5", modelString: "claude-sonnet-4-5" }),
        makeModel({ modelId: "claude-opus-4-5", modelString: "claude-opus-4-5" }),
      ],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929", {
          lifecycle: "deprecated",
          deprecatedAt: "2026-09-30",
          retiresAt: "2026-11-30",
        }),
        makeUpstream("claude-opus-4-5-20251101", { lifecycle: "active" }),
      ),
      { now: NOW },
    )
    expect(report.onlyInCatalog).toHaveLength(0)
    // …and the dated snapshot must not be re-reported as an upstream-only model either
    expect(report.onlyUpstream).toHaveLength(0)
    // the deprecation must still come through, attached to the alias
    const row = report.lifecycle.find((entry) => entry.modelId === "claude-sonnet-4-5")
    expect(row?.upstreamId).toBe("claude-sonnet-4-5-20250929")
    expect(row?.lifecycle).toBe("deprecated")
    expect(report.upcomingRetirements.map((entry) => entry.modelId)).toEqual(["claude-sonnet-4-5"])
  })

  it("flags a retirement date already in the past", () => {
    // Real case: o4-mini answers 200 with shutdown_date 2026-10-23 — already gone,
    // probably from a grace window. Staying silent because it is not "upcoming"
    // would hide the worst state a catalog entry can be in.
    const report = buildReport(
      "openai",
      [makeModel({ provider: "openai", modelId: "o4-mini", modelString: "o4-mini" })],
      upstreamOf(makeUpstream("o4-mini", { retiresAt: "2026-10-23" })),
      { now: NOW },
    )
    const row = report.lifecycle[0]
    expect(row?.warnings).toContain("retires_at is in the past (22d ago)")
    expect(report.upcomingRetirements).toHaveLength(0)
  })

  it("treats an unknown lifecycle as something to review, not as active", () => {
    // A default that maps unknown → active is how retirements get silently lost.
    const report = buildReport(
      "anthropic",
      [makeModel()],
      upstreamOf(
        makeUpstream("claude-sonnet-4-5-20250929", { lifecycle: "retired", retiresAt: "2026-11-01" }),
      ),
      { now: NOW },
    )
    const row = report.lifecycle[0]
    expect(row?.lifecycle).toBe("retired")
    expect(row?.warnings).toContain("upstream retired, catalog active")
    // already past — reported as mismatched, but not in the upcoming-retirements window
    expect(report.upcomingRetirements).toHaveLength(0)
  })

  it("declares what is not comparable instead of guessing", () => {
    expect(buildReport("anthropic", [], [], { now: NOW }).notComparable.join(" ")).toContain(
      "capabilities.tools",
    )
    expect(buildReport("openai", [], [], { now: NOW }).notComparable.join(" ")).toContain(
      "context.maxTokens",
    )
  })
})

describe("renderTable", () => {
  it("aligns columns and draws a rule under the header", () => {
    const [header, rule, row] = renderTable(
      ["id", "note"],
      [
        ["a", "short"],
        ["bbbb", "x"],
      ],
    )
    expect(header?.startsWith("id")).toBe(true)
    expect(rule).toContain("-")
    expect(row?.startsWith("a   ")).toBe(true)
  })

  it("flattens and truncates a long cell so the table stays readable", () => {
    const longNote = `line one\nline two ${"x".repeat(200)}`
    const [, , row] = renderTable(["note"], [[longNote]])
    expect(row?.includes("\n")).toBe(false)
    expect(row?.endsWith("…")).toBe(true)
  })
})

describe("parseArgs", () => {
  it("defaults to every provider, human output and a 90-day window", () => {
    const opts = parseArgs([])
    expect(opts.providers).toEqual(["anthropic", "openai"])
    expect(opts.json).toBe(false)
    expect(opts.upcomingDays).toBe(90)
    expect(opts.allUpstream).toBe(false)
  })

  it("accepts one provider and the flags", () => {
    const opts = parseArgs([
      "--provider",
      "openai",
      "--json",
      "--all-upstream",
      "--upcoming-days",
      "30",
      "--limit",
      "50",
    ])
    expect(opts.providers).toEqual(["openai"])
    expect(opts.json).toBe(true)
    expect(opts.allUpstream).toBe(true)
    expect(opts.upcomingDays).toBe(30)
    expect(opts.limit).toBe(50)
  })

  it("rejects an unknown provider, a bad number and an unknown flag", () => {
    expect(() => parseArgs(["--provider", "nope"])).toThrow(/--provider expects/)
    expect(() => parseArgs(["--upcoming-days", "0"])).toThrow(/positive number/)
    expect(() => parseArgs(["--limit", "2.5"])).toThrow(/positive integer/)
    expect(() => parseArgs(["--bogus"])).toThrow(/Unknown argument/)
  })

  it("rejects --apply: this script only reports", () => {
    expect(() => parseArgs(["--apply"])).toThrow(/--apply does not exist/)
  })
})
