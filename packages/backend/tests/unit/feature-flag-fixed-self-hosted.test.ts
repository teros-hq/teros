import { describe, expect, it, mock } from "bun:test"
import { FEATURE_FLAG_KEYS, getRegistryDefault, isCloudEdition } from "@teros/shared"
import { UserService } from "../../src/auth/user-service"
import { createCachedGlobalFlag } from "../../src/services/cached-global-flag"
import { FeatureFlagService } from "../../src/services/feature-flag-service"

const FLIPPED: Record<string, { type: string; registry: unknown; opposite: unknown }> = {
  "flows.enabled": { type: "boolean", registry: false, opposite: true },
  "voice.engine": { type: "string", registry: "elevenlabs", opposite: "openai" },
  "voice.endpointing-ms": { type: "number", registry: 200, opposite: 900 },
  "access.auto-grant": { type: "boolean", registry: false, opposite: true },
}

const context = { userId: "usr_admin", workspaceId: "wks_1" }

function storedDb() {
  const flags = FEATURE_FLAG_KEYS.map((key) => {
    const flipped = FLIPPED[key]
    const value = flipped ? flipped.opposite : getRegistryDefault(key)
    return {
      key,
      type: flipped?.type ?? typeof value,
      description: key,
      category: "x",
      defaultValue: value,
      ...(flipped ? { rollout: { value: flipped.opposite, percentage: 100 } } : {}),
    }
  })
  const overrides = Object.entries(FLIPPED).flatMap(([key, f]) => [
    { key, targetType: "user", targetId: context.userId, value: f.opposite },
    { key, targetType: "workspace", targetId: context.workspaceId, value: f.opposite },
  ])
  const match = (doc: any, query: any) => Object.entries(query).every(([k, v]) => doc[k] === v)
  const collections: Record<string, any[]> = { feature_flags: flags, feature_flag_overrides: overrides }
  return {
    collection: (name: string) => {
      const docs = collections[name] ?? []
      return {
        findOne: async (query: any) => docs.find((d) => match(d, query)) ?? null,
        find: (query: any = {}) => {
          const found = docs.filter((d) => match(d, query))
          return { toArray: async () => found, sort: () => ({ toArray: async () => found }) }
        },
      }
    },
  } as any
}

const selfHosted = () => new FeatureFlagService(storedDb(), () => false)
const cloud = () => new FeatureFlagService(storedDb(), () => true)

describe("feature flags on a self-hosted Teros keep their released value", () => {
  for (const [key, f] of Object.entries(FLIPPED)) {
    it(`${key} (${f.type}) resolves to the registry default whatever is stored`, async () => {
      const service = selfHosted()
      expect(await service.resolve(key, context)).toEqual(f.registry)
      expect(await service.resolve(key, {})).toEqual(f.registry)
      expect(await service.resolve(key, context, { value: f.opposite as any, percentage: 100 })).toEqual(f.registry)
      expect((await service.resolveAll(context))[key]).toEqual(f.registry)
      expect(await service.resolveWithSource(key, context)).toEqual({ value: f.registry as any, source: "default", type: f.type })
      expect((await service.resolveAllWithSource(context))[key]).toEqual({ value: f.registry as any, source: "default", type: f.type })
    })
  }

  it("resolveAll and resolveAllWithSource return every registry flag at its default", async () => {
    const service = selfHosted()
    const all = await service.resolveAll(context)
    const withSource = await service.resolveAllWithSource(context)
    expect(Object.keys(all).sort()).toEqual([...FEATURE_FLAG_KEYS].sort())
    for (const key of FEATURE_FLAG_KEYS) {
      expect(all[key]).toEqual(getRegistryDefault(key))
      expect(withSource[key].value).toEqual(getRegistryDefault(key))
      expect(withSource[key].source).toBe("default")
    }
  })

  it("the cached global getter holds the registry default", async () => {
    const cached = createCachedGlobalFlag(selfHosted(), "flows.enabled", { intervalMs: 60_000 })
    await new Promise((r) => setTimeout(r, 5))
    expect(cached.get()).toBe(false)
    cached.stop()
  })

  it("an unknown flag is still refused", async () => {
    await expect(selfHosted().resolve("retired.cloud-only-flag", {})).rejects.toThrow("Unknown feature flag")
    expect(await selfHosted().resolveWithSource("retired.cloud-only-flag", {})).toBeNull()
  })

  it.if(!isCloudEdition())("access.auto-grant keeps its self-hosted rule: everyone gets in", async () => {
    const users = new UserService({ collection: () => ({}) } as never)
    users.setFeatureFlagService(selfHosted())
    // @ts-expect-error private
    expect(await users.resolveAutoGrantAccess()).toBe(true)
  })
})

describe("feature flags on cloud resolve as before", () => {
  for (const [key, f] of Object.entries(FLIPPED)) {
    it(`${key} (${f.type}): the user override wins`, async () => {
      const service = cloud()
      expect(await service.resolve(key, context)).toEqual(f.opposite)
      expect((await service.resolveAll(context))[key]).toEqual(f.opposite)
      expect(await service.resolveWithSource(key, context)).toEqual({ value: f.opposite as any, source: "user_override", type: f.type })
      expect((await service.resolveAllWithSource(context))[key]).toMatchObject({ value: f.opposite, source: "user_override" })
      expect(await service.resolve(key, {})).toEqual(f.opposite)
    })
  }

  it("the cached global getter reads the stored default", async () => {
    const cached = createCachedGlobalFlag(cloud(), "flows.enabled", { intervalMs: 60_000 })
    await new Promise((r) => setTimeout(r, 5))
    expect(cached.get()).toBe(true)
    cached.stop()
  })

  it.if(isCloudEdition())("access.auto-grant follows the stored flag", async () => {
    const users = new UserService({ collection: () => ({}) } as never)
    users.setFeatureFlagService(cloud())
    // @ts-expect-error private
    expect(await users.resolveAutoGrantAccess()).toBe(true)
    const off = new UserService({ collection: () => ({}) } as never)
    off.setFeatureFlagService({ resolve: mock(async () => false) } as never)
    // @ts-expect-error private
    expect(await off.resolveAutoGrantAccess()).toBe(false)
  })
})
