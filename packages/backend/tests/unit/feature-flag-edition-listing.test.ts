import { describe, expect, it } from "bun:test"
import { FEATURE_FLAG_KEYS, isCloudEdition } from "@teros/shared"
import { createCachedGlobalFlag } from "../../src/services/cached-global-flag"
import { FeatureFlagService } from "../../src/services/feature-flag-service"

function fakeDb(keys: string[]) {
  const docs = keys.map((key) => ({ key, type: "boolean", defaultValue: false, description: key, category: "x" }))
  const col = {
    find: () => ({ sort: () => ({ toArray: async () => docs }), toArray: async () => docs }),
    findOne: async () => null,
  }
  return { collection: () => col } as any
}

describe("feature flag listing by edition", () => {
  it("a self-hosted install lists only the flags its registry defines", async () => {
    if (isCloudEdition()) return
    const known = FEATURE_FLAG_KEYS[0]
    const service = new FeatureFlagService(fakeDb([known, "retired.cloud-only-flag"]))
    const keys = (await service.listFlags()).map((f) => f.key)
    expect(keys).toEqual([known])
  })

  it("a flag the registry does not define stays off without polling", async () => {
    let calls = 0
    const flags = { resolve: async () => { calls++; return true } } as any
    const cached = createCachedGlobalFlag(flags, "retired.cloud-only-flag", { intervalMs: 5 })
    await new Promise((r) => setTimeout(r, 20))
    expect(cached.get()).toBe(false)
    expect(calls).toBe(0)
    cached.stop()
  })

  it("a registered flag is still resolved and cached", async () => {
    const key = FEATURE_FLAG_KEYS.find((k) => k === "automate_v1") ?? FEATURE_FLAG_KEYS[0]
    const flags = { resolve: async () => true } as any
    const cached = createCachedGlobalFlag(flags, key, { intervalMs: 60_000 })
    await new Promise((r) => setTimeout(r, 5))
    expect(cached.get()).toBe(true)
    cached.stop()
  })
})
