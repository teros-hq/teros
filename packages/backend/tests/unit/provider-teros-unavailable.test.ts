import { describe, expect, it } from "bun:test"
import { terosProviderAvailable } from "../../src/models/providers/teros"
import { createListProvidersHandler } from "../../src/handlers/domains/provider/list"
import { VALID_PROVIDER_TYPES } from "../../src/handlers/domains/provider/add"
import { ProviderService } from "../../src/services/provider-service"
import { InMemoryDb } from "./_in-memory-db"

const USER = "user_noterosaaaaaaa"

async function seedLegacy(opts: { pinTeros?: boolean; ownDefault?: boolean } = {}) {
  const db = new InMemoryDb()
  const now = new Date().toISOString()
  await db.collection("user_providers").insertOne({
    providerId: "prov_teros",
    userId: USER,
    providerType: "teros",
    displayName: "Teros",
    status: "active",
    isDefault: !opts.ownDefault,
    models: [{ modelId: "teros-l", name: "Model L", modelString: "teros-l", capabilities: {} }],
    defaultModelId: "teros-l",
    createdAt: now,
    updatedAt: now,
  })
  if (opts.ownDefault) {
    await db.collection("user_providers").insertOne({
      providerId: "prov_own",
      userId: USER,
      providerType: "ollama",
      displayName: "Mine",
      status: "active",
      isDefault: true,
      models: [{ modelId: "own-model", name: "Own", modelString: "own-model", capabilities: {} }],
      defaultModelId: "own-model",
      createdAt: now,
      updatedAt: now,
    })
  }
  await db.collection("agents").insertOne({
    agentId: "agent_x",
    ownerId: USER,
    ...(opts.pinTeros ? { selectedProviderId: "prov_teros", selectedModelId: "teros-l" } : {}),
  })
  return db
}

describe.if(!terosProviderAvailable())("an install without the Teros provider", () => {
  it("provider.add does not offer the teros type", () => {
    expect(VALID_PROVIDER_TYPES).not.toContain("teros")
    expect(VALID_PROVIDER_TYPES).toContain("ollama")
  })

  it("signup provisioning creates no Teros provider", async () => {
    const db = new InMemoryDb()
    const created = await new ProviderService(db as never).ensureDefaultTerosProvider(USER)
    expect(created).toBeNull()
    expect(await db.collection("user_providers").find({ userId: USER }).toArray()).toEqual([])
  })

  it("provider.list hides a Teros record left by an older release", async () => {
    const db = await seedLegacy({ ownDefault: true })
    const list = createListProvidersHandler(new ProviderService(db as never))
    const out = (await list({ userId: USER } as never)) as { providers: Array<{ providerType: string }> }
    expect(out.providers.map((p) => p.providerType)).toEqual(["ollama"])
  })

  it("an agent pinned to a leftover Teros record falls back to the person's own default", async () => {
    const db = await seedLegacy({ pinTeros: true, ownDefault: true })
    const resolved = await new ProviderService(db as never).resolveProviderForAgent("agent_x")
    expect(resolved?.provider.providerType).toBe("ollama")
  })

  it("a leftover Teros default is not used", async () => {
    const db = await seedLegacy()
    const resolved = await new ProviderService(db as never).resolveProviderForAgent("agent_x")
    expect(resolved).toBeNull()
    expect(await new ProviderService(db as never).resolveUserDefaultProvider(USER)).toBeNull()
  })
})
