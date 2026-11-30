/**
 * Every write of a model id onto an agent or core must name a model that exists
 * in the catalog (Pablo, 2026-11-19). Absent -> MODEL_NOT_IN_CATALOG and nothing
 * is written. Present -> passes, deprecated included (a deprecated model may be
 * legitimately in use; only absence is a configuration error). An unchanged
 * value is never re-validated, so saving other fields can't be blocked.
 */
import { describe, expect, it, mock } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { perPersonProviders } from "./_per-person-providers"
import type { WsHandlerContext } from "@teros/shared"
import { createSetModelHandler } from "../../src/handlers/domains/agent/set-model"
import { createCreateCoreHandler } from "../../src/handlers/domains/agent/create-core"
import { createUpdateCoreHandler } from "../../src/handlers/domains/agent/update-core"
import { createUpdateAgentHandler } from "../../src/handlers/domains/agent/update"
import { catalogOrProviderLookup, modelNotInCatalogMessage } from "../../src/handlers/domains/agent/assert-model-in-catalog"

const ctx = { userId: "u", connectionId: "c", sessionId: "s" } as WsHandlerContext
const CATALOG: Record<string, any> = {
  "good-model": { modelId: "good-model", status: "active" },
  "old-model": { modelId: "old-model", status: "deprecated" },
}
const GHOST = "claude-sonet-4" // typo, not in catalog

function makeDb(agentExtra: any = {}) {
  const updateOne = mock(async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }))
  const agent = { agentId: "ag", ownerId: "u", ...agentExtra }
  const providers = [{ providerId: "p", userId: "u", models: [{ modelId: "good-model" }, { modelId: "old-model" }, { modelId: GHOST }] }]
  const db = {
    collection: (name: string) => {
      if (name === "agents") return { findOne: async () => agent, updateOne }
      if (name === "models") return { findOne: async (f: any) => CATALOG[f.modelId] ?? null }
      if (name === "agent_cores") return { findOne: async () => ({ coreId: "c1", modelId: "good-model" }) }
      return {
        find: (f: any) => ({ toArray: async () => providers.filter((p) => f.providerId.$in.includes(p.providerId)) }),
        findOne: async (f: any) => providers.find((p) => p.providerId === f.providerId) ?? null,
      }
    },
  } as any
  return { db, updateOne }
}

describe("agent.set-model — catalog check", () => {
  perPersonProviders()
  it("rejects a modelId missing from the catalog with an actionable error", async () => {
    const { db, updateOne } = makeDb()
    await expect(createSetModelHandler(db)(ctx, { agentId: "ag", providerId: "p", modelId: GHOST })).rejects.toMatchObject({
      code: "MODEL_NOT_IN_CATALOG",
      message: modelNotInCatalogMessage(GHOST),
    })
    expect(updateOne).not.toHaveBeenCalled()
  })
  it("accepts an active catalog model", async () => {
    const { db, updateOne } = makeDb()
    await createSetModelHandler(db)(ctx, { agentId: "ag", providerId: "p", modelId: "good-model" })
    expect(updateOne).toHaveBeenCalledTimes(1)
  })
  it("accepts a deprecated catalog model (decision: only absence is an error)", async () => {
    const { db, updateOne } = makeDb()
    await createSetModelHandler(db)(ctx, { agentId: "ag", providerId: "p", modelId: "old-model" })
    expect(updateOne).toHaveBeenCalledTimes(1)
  })
  it("does not re-validate an unchanged pin", async () => {
    const { db, updateOne } = makeDb({ selectedModelId: GHOST })
    await createSetModelHandler(db)(ctx, { agentId: "ag", providerId: "p", modelId: GHOST })
    expect(updateOne).toHaveBeenCalledTimes(1)
  })
})

describe("agent.update — catalog check", () => {
  const mk = (db: any) => createUpdateAgentHandler(db, { publish: async () => {} } as any, {} as any)
  it("rejects a selectedModelId missing from the catalog", async () => {
    const { db, updateOne } = makeDb()
    await expect(mk(db)(ctx, { agentId: "ag", selectedModelId: GHOST })).rejects.toMatchObject({ code: "MODEL_NOT_IN_CATALOG" })
    expect(updateOne).not.toHaveBeenCalled()
  })
})

describe("agent core writes — catalog check", () => {
  const modelService = { getModel: async (id: string) => CATALOG[id] ?? null } as any
  const createCore = (updateAgentCore = mock(async () => null)) => {
    const createAgentCore = mock(async (d: any) => ({ ...d, status: "active" }))
    return { createAgentCore, handler: createCreateCoreHandler(adminDb(), { ...modelService, createAgentCore } as any) }
  }
  function adminDb() {
    return { collection: (n: string) => ({ findOne: async () => (n === "agent_cores" ? { modelId: "good-model" } : { userId: "u", role: "admin", isSystemAdmin: true }) }) } as any
  }
  const base = { coreId: "c1", coreType: "agent", name: "n", fullName: "f", systemPrompt: "s" }

  it("create-core rejects an unknown modelId and never creates", async () => {
    const { handler, createAgentCore } = createCore()
    await expect(handler(ctx, { ...base, modelId: GHOST })).rejects.toMatchObject({ code: "MODEL_NOT_IN_CATALOG" })
    expect(createAgentCore).not.toHaveBeenCalled()
  })
  it("create-core accepts active and deprecated models", async () => {
    for (const modelId of ["good-model", "old-model"]) {
      const { handler, createAgentCore } = createCore()
      await handler(ctx, { ...base, modelId })
      expect(createAgentCore).toHaveBeenCalledTimes(1)
    }
  })
  it("update-core rejects an unknown modelId, accepts deprecated", async () => {
    const updateAgentCore = mock(async (_id: string, u: any) => ({ coreId: "c1", coreType: "agent", ...u }))
    const handler = createUpdateCoreHandler(adminDb(), { ...modelService, updateAgentCore } as any)
    await expect(handler(ctx, { coreId: "c1", updates: { modelId: GHOST } })).rejects.toMatchObject({ code: "MODEL_NOT_IN_CATALOG" })
    expect(updateAgentCore).not.toHaveBeenCalled()
    await handler(ctx, { coreId: "c1", updates: { modelId: "old-model" } })
    expect(updateAgentCore).toHaveBeenCalledTimes(1)
  })
})

describe("agent pins — models discovered from an openai-compatible endpoint", () => {
  perPersonProviders()
  function compatibleDb(models: any[]) {
    const updateOne = mock(async () => ({ acknowledged: true, matchedCount: 1, modifiedCount: 1 }))
    const providers = [{ providerId: "oc", userId: "u", providerType: "openai-compatible", models }]
    const db = {
      collection: (name: string) => {
        if (name === "agents") return { findOne: async () => ({ agentId: "ag", ownerId: "u" }), updateOne }
        if (name === "models") return { findOne: async () => null }
        return {
          find: (f: any) => ({ toArray: async () => providers.filter((p) => f.providerId.$in.includes(p.providerId)) }),
          findOne: async (f: any) =>
            providers.find((p) => p.providerId === f.providerId && (!("userId" in f) || p.userId === f.userId)) ?? null,
        }
      },
    } as any
    return { db, updateOne }
  }

  it.if(!isCloudEdition())("accepts a model the chosen openai-compatible provider lists", async () => {
    const { db, updateOne } = compatibleDb([{ modelId: "openai-compatible-kimi-k3-1-pro" }])
    await createSetModelHandler(db)(ctx, { agentId: "ag", providerId: "oc", modelId: "openai-compatible-kimi-k3-1-pro" })
    expect(updateOne).toHaveBeenCalledTimes(1)
  })

  it("rejects a model the provider no longer offers", async () => {
    const { db, updateOne } = compatibleDb([{ modelId: "openai-compatible-old", gone: true }])
    await expect(
      createSetModelHandler(db)(ctx, { agentId: "ag", providerId: "oc", modelId: "openai-compatible-old" }),
    ).rejects.toMatchObject({ code: "MODEL_NOT_IN_CATALOG" })
    expect(updateOne).not.toHaveBeenCalled()
  })

  it.if(!isCloudEdition())("never reads the models of another person's provider", async () => {
    const { db } = compatibleDb([{ modelId: "openai-compatible-kimi-k3-1-pro" }])
    expect(await catalogOrProviderLookup(db, "oc", "u")("openai-compatible-kimi-k3-1-pro")).not.toBeNull()
    expect(await catalogOrProviderLookup(db, "oc", "someone-else")("openai-compatible-kimi-k3-1-pro")).toBeNull()
  })

  it.if(!isCloudEdition())("agent.update accepts a discovered model of the provider it pins", async () => {
    const { db, updateOne } = compatibleDb([{ modelId: "openai-compatible-glm5-3" }])
    const handler = createUpdateAgentHandler(db, { publish: async () => {} } as any, {} as any)
    await handler(ctx, { agentId: "ag", selectedProviderId: "oc", selectedModelId: "openai-compatible-glm5-3" })
    expect(updateOne).toHaveBeenCalled()
  })
})
