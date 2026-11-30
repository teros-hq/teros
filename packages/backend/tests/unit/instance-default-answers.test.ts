import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { InMemoryDb } from "./_in-memory-db"
import { ProviderService, type ProviderModel, type UserProviderRecord } from "../../src/services/provider-service"
import { findDefaultProvider, instanceEdition } from "../../src/services/instance-providers"
import { register as registerProviderDomain } from "../../src/handlers/domains/provider"

const ADMIN = "user_admin"
const DANI = "user_dani"
const TESTED = "2026-11-24T09:00:00.000Z"

const model = (modelId: string): ProviderModel => ({
  modelId,
  modelString: modelId,
  capabilities: { streaming: true, tools: true, vision: false, thinking: false, reasoningLevel: 0 },
  context: { maxTokens: 128_000, maxOutputTokens: 8_000 },
})

const working = (providerId: string, createdAt: string, over: Partial<UserProviderRecord> = {}): UserProviderRecord => ({
  providerId,
  userId: ADMIN,
  providerType: "openai-compatible",
  displayName: providerId,
  config: { baseUrl: `http://${providerId}.local/v1` },
  models: [model(`${providerId}-a`)],
  defaultModelId: `${providerId}-a`,
  priority: 100,
  status: "active",
  lastTestedAt: TESTED,
  createdAt,
  updatedAt: createdAt,
  ...over,
})

const neverAnswered = (providerId: string, createdAt: string, over: Partial<UserProviderRecord> = {}): UserProviderRecord => ({
  providerId,
  userId: ADMIN,
  providerType: "ollama",
  displayName: providerId,
  config: { baseUrl: "http://host.docker.internal:9" },
  models: [],
  priority: 100,
  status: "active",
  createdAt,
  updatedAt: createdAt,
  ...over,
})

function seed(providers: UserProviderRecord[]): InMemoryDb {
  const db = new InMemoryDb()
  db.seed("users", [
    { userId: ADMIN, role: "super", status: "active", profile: { email: "a@x" }, createdAt: new Date("2026-01-01") },
    { userId: DANI, role: "user", status: "active", profile: { email: "d@x" }, createdAt: new Date("2026-02-01") },
  ])
  db.seed("user_providers", providers)
  db.seed("agents", [
    { agentId: "ag_new", ownerId: ADMIN, coreId: "core_1", selectedProviderId: null, selectedModelId: null },
    { agentId: "ag_dani", ownerId: DANI, coreId: "core_1", selectedProviderId: null, selectedModelId: null },
  ])
  return db
}

const ctx = (userId: string) => ({ userId, sessionId: "s", connectionId: "c" }) as any

function providerRouter(db: InMemoryDb) {
  const handlers: Record<string, (c: any, d?: any) => Promise<any>> = {}
  registerProviderDomain({ register: (a: string, h: any) => (handlers[a] = h) } as any, {
    db: db as any,
    providerService: new ProviderService(db as any),
  })
  return handlers
}

const resolved = async (db: InMemoryDb, agentId = "ag_new") => {
  const r = await new ProviderService(db as any).resolveProviderForAgent(agentId)
  return r ? `${r.provider.providerId}/${r.model?.modelId}` : null
}

const defaults = (db: InMemoryDb) =>
  db.collection("user_providers").docs.filter((p) => p.isDefault === true).map((p) => p.providerId).sort()

const realIsCloud = instanceEdition.isCloud
let silence: Array<ReturnType<typeof spyOn>> = []

beforeEach(() => {
  silence = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})]
})

afterEach(() => {
  instanceEdition.isCloud = realIsCloud
  for (const s of silence) s.mockRestore()
})

describe("self-hosted: the instance default is always a provider that answered", () => {
  beforeEach(() => {
    instanceEdition.isCloud = () => false
  })

  it("[IPROV-AC-11] a provider connected without a default claim (OAuth): a new agent answers on it and it becomes the one default", async () => {
    const db = seed([working("prov_oauth", "2026-11-24T10:00:00.000Z")])
    expect(await resolved(db)).toBe("prov_oauth/prov_oauth-a")
    expect(defaults(db)).toEqual(["prov_oauth"])
  })

  it("[IPROV-AC-11] the default provider is deleted while another works: the other one is used and shown as the default", async () => {
    const db = seed([working("prov_a", "2026-11-24T10:00:00.000Z", { isDefault: true }), working("prov_b", "2026-11-24T11:00:00.000Z")])
    await providerRouter(db)["provider.delete"](ctx(ADMIN), { providerId: "prov_a" })
    const listed = await providerRouter(db)["provider.list"](ctx(ADMIN))
    expect(listed.providers.filter((p: any) => p.isDefault).map((p: any) => p.providerId)).toEqual(["prov_b"])
    expect(await resolved(db)).toBe("prov_b/prov_b-a")
  })

  it("[IPROV-AC-11] a default that never answered or has no models is passed over for one that works, for an admin and a non-admin", async () => {
    for (const dead of [
      neverAnswered("prov_dead", "2026-11-24T08:00:00.000Z", { isDefault: true }),
      neverAnswered("prov_dead", "2026-11-24T08:00:00.000Z", { isDefault: true, models: [model("ollama-qwen3-coder-30b")] }),
      working("prov_dead", "2026-11-24T08:00:00.000Z", { isDefault: true, models: [] }),
    ]) {
      const db = seed([dead, working("prov_ok", "2026-11-24T10:00:00.000Z")])
      expect(await resolved(db, "ag_dani")).toBe("prov_ok/prov_ok-a")
      expect(await resolved(db)).toBe("prov_ok/prov_ok-a")
      expect(defaults(db)).toEqual(["prov_ok"])
    }
  })

  it("[IPROV-AC-11] leftovers from failed adds, one flagged default, plus one that works: the one that works serves the new agent", async () => {
    const leftovers = Array.from({ length: 8 }, (_, i) =>
      neverAnswered(`prov_left${i}`, `2026-11-24T0${i}:00:00.000Z`, { isDefault: i === 7, models: i % 2 ? [model("ollama-qwen3-coder-30b")] : [] }),
    )
    const db = seed([...leftovers, working("prov_ok", "2026-11-24T10:00:00.000Z")])
    expect(await resolved(db)).toBe("prov_ok/prov_ok-a")
    expect(defaults(db)).toEqual(["prov_ok"])
    const listed = await providerRouter(db)["provider.list"](ctx(ADMIN))
    expect(listed.providers.filter((p: any) => p.isDefault).map((p: any) => p.providerId)).toEqual(["prov_ok"])
  })

  it("[IPROV-AC-11] a provider that never answered set as default by hand does not take the default from one that works", async () => {
    const db = seed([working("prov_ok", "2026-11-24T10:00:00.000Z", { isDefault: true }), neverAnswered("prov_dead", "2026-11-24T11:00:00.000Z")])
    await providerRouter(db)["provider.update"](ctx(ADMIN), { providerId: "prov_dead", isDefault: true })
    expect(await resolved(db)).toBe("prov_ok/prov_ok-a")
    expect(defaults(db)).toEqual(["prov_ok"])
  })

  it("[IPROV-AC-11] a default that works is kept and nothing is written; with nothing that works the flagged default stays as before", async () => {
    const db = seed([working("prov_a", "2026-11-24T10:00:00.000Z"), working("prov_b", "2026-11-24T11:00:00.000Z", { isDefault: true })])
    const before = JSON.stringify(db.collection("user_providers").docs)
    expect(await resolved(db)).toBe("prov_b/prov_b-a")
    expect(JSON.stringify(db.collection("user_providers").docs)).toBe(before)

    const dead = seed([neverAnswered("prov_dead", "2026-11-24T08:00:00.000Z", { isDefault: true, models: [model("m")] })])
    expect((await findDefaultProvider<any>(dead as any, ADMIN))?.providerId).toBe("prov_dead")
    expect(await findDefaultProvider(seed([neverAnswered("prov_x", "2026-11-24T08:00:00.000Z")]) as any, ADMIN)).toBeNull()
  })
})

describe("cloud: the default lookup is unchanged", () => {
  beforeEach(() => {
    instanceEdition.isCloud = () => true
  })

  it("[IPROV-AC-11] cloud keeps the flagged default even when it has no models, and writes nothing", async () => {
    const db = seed([neverAnswered("prov_dead", "2026-11-24T08:00:00.000Z", { providerType: "openai-compatible", isDefault: true }), working("prov_ok", "2026-11-24T10:00:00.000Z")])
    const before = JSON.stringify(db.collection("user_providers").docs)
    expect((await findDefaultProvider<any>(db as any, ADMIN))?.providerId).toBe("prov_dead")
    await providerRouter(db)["provider.list"](ctx(ADMIN))
    expect(await resolved(db)).toBeNull()
    expect(JSON.stringify(db.collection("user_providers").docs)).toBe(before)
  })
})
