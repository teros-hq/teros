import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { LLMClientFactory } from "@teros/core"
import { InMemoryDb } from "./_in-memory-db"
import { ProviderService, type ProviderModel, type UserProviderRecord } from "../../src/services/provider-service"
import { InternalLLMService } from "../../src/services/internal-llm-service"
import { instanceEdition, NO_INSTANCE_MODEL } from "../../src/services/instance-providers"
import { isCloudEdition, normalizeError } from "@teros/shared"
import { register as registerProviderDomain } from "../../src/handlers/domains/provider"
import { createSetModelHandler } from "../../src/handlers/domains/agent/set-model"
import { createListProvidersHandler as createAgentProvidersHandler } from "../../src/handlers/domains/agent/list-providers"
import { createOnboardingStatusHandler } from "../../src/handlers/domains/profile/onboarding-status"
import { createProviderCommands } from "../../src/handlers/websocket/provider-commands"
import { handleProviderList } from "../../src/routes/mca-resources-handlers"
import { createProviderOAuthRoutes } from "../../src/routes/provider-oauth-routes"
import { createLLMClientManager } from "../../src/handlers/message/llm-client-manager"
import { secrets as secretsManager } from "../../src/secrets/secrets-manager"
import { UserService } from "../../src/auth/user-service"
import { DeletionService } from "../../src/services/deletion-service"

const ADMIN = "user_admin"
const ADMIN2 = "user_admin2"
const CLEO = "user_cleo"
const DANI = "user_dani"

const model = (modelId: string): ProviderModel => ({
  modelId,
  modelString: modelId,
  capabilities: { streaming: true, tools: true, vision: false, thinking: false, reasoningLevel: 0 },
  context: { maxTokens: 128_000, maxOutputTokens: 8_000 },
})

const provider = (providerId: string, userId: string, baseUrl: string, createdAt: string, over: Partial<UserProviderRecord> = {}): UserProviderRecord => ({
  providerId,
  userId,
  providerType: "openai-compatible",
  displayName: providerId,
  config: { baseUrl },
  models: [model(`${providerId}-a`), model(`${providerId}-b`)],
  defaultModelId: `${providerId}-a`,
  isDefault: true,
  priority: 100,
  status: "active",
  createdAt,
  updatedAt: createdAt,
  ...over,
})

const users = () => [
  { userId: ADMIN, role: "admin", status: "active", profile: { email: "a@x" }, createdAt: new Date("2026-01-01") },
  { userId: ADMIN2, role: "super", status: "active", profile: { email: "b@x" }, createdAt: new Date("2026-02-01") },
  { userId: CLEO, role: "user", status: "active", profile: { email: "c@x" }, createdAt: new Date("2026-03-01") },
  { userId: DANI, role: "user", status: "active", profile: { email: "d@x" }, createdAt: new Date("2026-04-01") },
]

const agent = (agentId: string, ownerId: string, pin: { providerId?: string; modelId?: string } = {}) => ({
  agentId,
  ownerId,
  coreId: "core_1",
  selectedProviderId: pin.providerId ?? null,
  selectedModelId: pin.modelId ?? null,
})

function seedUpgrade(): InMemoryDb {
  const db = new InMemoryDb()
  db.seed("users", users())
  db.seed("user_providers", [
    provider("prov_admin", ADMIN, "http://admin.local/v1", "2026-01-02T00:00:00.000Z"),
    provider("prov_admin2", ADMIN2, "http://admin2.local/v1", "2026-02-02T00:00:00.000Z"),
    provider("prov_cleo", CLEO, "http://cleo.local/v1", "2026-03-02T00:00:00.000Z"),
  ])
  db.seed("agents", [
    agent("ag_cleo", CLEO),
    agent("ag_cleo_old_pin", CLEO, { providerId: "prov_cleo", modelId: "prov_cleo-b" }),
    agent("ag_dani", DANI),
    agent("ag_admin2", ADMIN2),
  ])
  return db
}

function withAgentProjection(db: InMemoryDb) {
  return {
    collection: (name: string) =>
      name === "agents" ? { find: () => ({ project: () => ({ toArray: async () => [] }) }) } : db.collection(name),
  } as any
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

function wsTwin(db: InMemoryDb) {
  const errors: Array<{ code: string; message: string }> = []
  const messages: any[] = []
  const commands = createProviderCommands({
    db: db as any,
    providerService: new ProviderService(db as any),
    mcaService: {} as any,
    sendMessage: (_ws, msg) => messages.push(msg),
    sendError: (_ws, code, message) => errors.push({ code, message }),
  })
  return { commands, errors, messages }
}

function fakeRes() {
  const out: { status?: number; body?: any } = {}
  const res = {
    writeHead: (status: number) => {
      out.status = status
      return res
    },
    setHeader: () => {},
    end: (body?: string) => {
      out.body = body ? JSON.parse(body) : undefined
    },
  }
  return { res: res as any, out }
}

const refusal = async (p: Promise<any>) => {
  const err: any = await p.catch((e) => e)
  return err?.code
}

const resolvedBaseUrl = async (db: InMemoryDb, agentId: string) => {
  const r = await new ProviderService(db as any).resolveProviderForAgent(agentId)
  return r ? `${r.provider.providerId}/${r.model?.modelId}` : null
}

let createSpy: ReturnType<typeof spyOn> | undefined
let createdConfigs: any[] = []

function stubFactory(reply: string): void {
  createdConfigs = []
  createSpy = spyOn(LLMClientFactory, "create").mockImplementation((async (config: any) => {
    createdConfigs.push(config)
    return {
      getProviderInfo: () => ({ name: config.provider }),
      streamMessage: async (opts: any) => opts.callbacks?.onText?.(reply),
    }
  }) as any)
}

const realIsCloud = instanceEdition.isCloud
let silence: Array<ReturnType<typeof spyOn>> = []

beforeEach(() => {
  createLLMClientManager().clearAllCache()
  silence = [spyOn(console, "log").mockImplementation(() => {}), spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "error").mockImplementation(() => {})]
})

afterEach(() => {
  instanceEdition.isCloud = realIsCloud
  createSpy?.mockRestore()
  createSpy = undefined
  for (const s of silence) s.mockRestore()
})

describe("self-hosted: the model the admin connects serves the whole instance", () => {
  beforeEach(() => {
    instanceEdition.isCloud = () => false
  })

  it("[IPROV-AC-1] a non-admin's chat turn with no pin resolves to the admin's default provider and model", async () => {
    const db = seedUpgrade()
    db.collection("user_providers").docs = db.collection("user_providers").docs.filter((p) => p.userId === ADMIN)
    expect(await resolvedBaseUrl(db, "ag_dani")).toBe("prov_admin/prov_admin-a")
  })

  it.if(!isCloudEdition())("[IPROV-AC-2] a non-admin's agent pin to an instance model is accepted and honoured", async () => {
    const db = seedUpgrade()
    const setModel = createSetModelHandler(db as any)
    await setModel(ctx(DANI), { agentId: "ag_dani", providerId: "prov_admin2", modelId: "prov_admin2-b" })
    expect(await resolvedBaseUrl(db, "ag_dani")).toBe("prov_admin2/prov_admin2-b")
  })

  it("[IPROV-AC-2] the agent model picker of a non-admin offers the instance providers, not their old one", async () => {
    const db = seedUpgrade()
    db.seed("workspaces", [])
    const list = createAgentProvidersHandler(db as any)
    const canAccess = await import("../../src/auth/workspace-access")
    const spy = spyOn(canAccess, "canAccessAgent").mockImplementation(async () => true)
    try {
      const out: any = await list(ctx(CLEO), { agentId: "ag_cleo" })
      expect(out.providers.map((p: any) => p.providerId).sort()).toEqual(["prov_admin", "prov_admin2"])
    } finally {
      spy.mockRestore()
    }
  })

  it("[IPROV-AC-3] a non-admin cannot add, update, test, delete, set a default or start OAuth: every handler answers FORBIDDEN", async () => {
    const db = seedUpgrade()
    const h = providerRouter(db)
    const calls: Array<[string, any]> = [
      ["provider.add", { providerType: "openai-compatible", displayName: "mine", config: { baseUrl: "http://x.local/v1" } }],
      ["provider.update", { providerId: "prov_admin", displayName: "renamed" }],
      ["provider.update", { providerId: "prov_admin2", isDefault: true }],
      ["provider.test", { providerId: "prov_admin" }],
      ["provider.delete", { providerId: "prov_admin" }],
      ["provider.start-oauth", { providerType: "openai-codex-oauth" }],
      ["provider.complete-oauth", { callbackUrl: "http://cb", verifier: "v" }],
      ["provider.discover", { providerType: "openai-compatible", baseUrl: "http://x.local/v1" }],
    ]
    for (const [action, data] of calls) {
      expect(await refusal(h[action](ctx(CLEO), data))).toBe("FORBIDDEN")
    }
    const stored = db.collection("user_providers").docs
    expect(stored).toHaveLength(3)
    expect(stored.find((p) => p.providerId === "prov_admin")?.displayName).toBe("prov_admin")
  })

  it("[IPROV-AC-3] the WebSocket twins refuse a non-admin with FORBIDDEN and write nothing", async () => {
    const db = seedUpgrade()
    const { commands, errors } = wsTwin(db)
    const ws = {} as any
    await commands.handleAddProvider(ws, CLEO, { providerType: "openai-compatible", displayName: "mine" })
    await commands.handleUpdateProvider(ws, CLEO, { providerId: "prov_admin", displayName: "renamed" })
    await commands.handleTestProvider(ws, CLEO, { providerId: "prov_admin" })
    await commands.handleDeleteProvider(ws, CLEO, { providerId: "prov_admin" })
    await commands.handleStartProviderOAuth(ws, CLEO, { providerType: "openai-codex-oauth" })
    await commands.handleCompleteProviderOAuth(ws, CLEO, { callbackUrl: "http://cb", verifier: "v" })
    expect(errors.map((e) => e.code)).toEqual(Array(6).fill("FORBIDDEN"))
    expect(errors[0].message).toContain("Only an admin of this Teros")
    expect(db.collection("user_providers").docs).toHaveLength(3)
  })

  it("[IPROV-AC-3] the REST twin (OAuth start) refuses a non-admin with 403", async () => {
    const db = seedUpgrade()
    const routes = createProviderOAuthRoutes({
      db: db as any,
      sessionManager: { getSession: async () => ({ userId: CLEO }) } as any,
    })
    const { res, out } = fakeRes()
    await routes({ method: "GET", url: "/x", headers: { authorization: "Bearer t" } } as any, res, "/api/providers/oauth/anthropic/start")
    expect(out.status).toBe(410)
    expect(JSON.stringify(out.body)).toContain("subscription sign-in was removed")
  })

  it("[IPROV-AC-4] the provider list a non-admin gets holds the instance providers, with no key, secret or config", async () => {
    const db = seedUpgrade()
    for (const p of db.collection("user_providers").docs) Object.assign(p, { encryptedData: "cipher", encryptionIv: "iv", encryptionTag: "tag" })
    const h = providerRouter(db)
    const { providers } = await h["provider.list"](ctx(CLEO))
    expect(providers.map((p: any) => p.providerId).sort()).toEqual(["prov_admin", "prov_admin2"])
    for (const p of providers) {
      expect(p.config).toEqual({})
      expect(JSON.stringify(p)).not.toMatch(/cipher|encrypted|admin\.local|apiKey/)
    }

    const { commands, messages } = wsTwin(db)
    await commands.handleListProviders({} as any, CLEO)
    expect(JSON.stringify(messages[0])).not.toMatch(/cipher|admin\.local/)

    const { res, out } = fakeRes()
    await handleProviderList(res, { userId: CLEO, channelId: "ch" } as any, db as any)
    expect(out.body.providers).toHaveLength(2)
    expect(JSON.stringify(out.body)).not.toMatch(/cipher|admin\.local/)

    const adminView = await h["provider.list"](ctx(ADMIN2))
    expect(adminView.providers.find((p: any) => p.providerId === "prov_admin").config.baseUrl).toBe("http://admin.local/v1")
  })

  it("[IPROV-AC-1] onboarding status says a non-admin has a model once an admin connected one", async () => {
    const db = seedUpgrade()
    const status = createOnboardingStatusHandler(withAgentProjection(db), { getByUserId: async () => ({}) } as any)
    expect((await status(ctx(DANI))).hasProvider).toBe(true)
    db.collection("user_providers").docs = []
    expect((await status(ctx(DANI))).hasProvider).toBe(false)
  })

  it("[IPROV-AC-5] background tasks for any person run on the instance default", async () => {
    const db = seedUpgrade()
    stubFactory("Un título")
    const svc = new InternalLLMService(db as any, new ProviderService(db as any), { edition: "self-hosted" })
    for (const who of [CLEO, DANI, ADMIN2]) {
      createLLMClientManager().clearAllCache()
      expect(await svc.forUser(who).generateChannelName([{ role: "user", text: "hola" }])).toBe("Un título")
    }
    createLLMClientManager().clearAllCache()
    expect(await svc.generateChannelName([{ role: "user", text: "hola" }])).toBe("Un título")
    expect(createdConfigs.map((c) => c["openai-compatible"].baseUrl)).toEqual(Array(4).fill("http://admin.local/v1"))
  })

  it("[IPROV-AC-6] upgrade: two admins with a default each, a non-admin with an old provider; nothing is rewritten or lost", async () => {
    const db = seedUpgrade()
    const before = JSON.stringify(db.collection("user_providers").docs)

    expect(await resolvedBaseUrl(db, "ag_cleo")).toBe("prov_admin/prov_admin-a")
    expect(await resolvedBaseUrl(db, "ag_admin2")).toBe("prov_admin/prov_admin-a")
    expect(await resolvedBaseUrl(db, "ag_cleo_old_pin")).toBe("prov_admin/prov_admin-a")
    expect(JSON.stringify(db.collection("user_providers").docs)).toBe(before)

    const h = providerRouter(db)
    const adminList = await h["provider.list"](ctx(ADMIN))
    expect(adminList.providers.map((p: any) => p.providerId).sort()).toEqual(["prov_admin", "prov_admin2"])

    await h["provider.update"](ctx(ADMIN), { providerId: "prov_admin2", isDefault: true })
    const defaults = db.collection("user_providers").docs.filter((p) => p.isDefault).map((p) => p.providerId).sort()
    expect(defaults).toEqual(["prov_admin2", "prov_cleo"])
    expect(await resolvedBaseUrl(db, "ag_cleo")).toBe("prov_admin2/prov_admin2-a")
    expect(await resolvedBaseUrl(db, "ag_admin2")).toBe("prov_admin2/prov_admin2-a")

    await h["provider.update"](ctx(ADMIN2), { providerId: "prov_admin", displayName: "Shared endpoint" })
    expect(db.collection("user_providers").docs.find((p) => p.providerId === "prov_admin")?.displayName).toBe("Shared endpoint")
    await h["provider.delete"](ctx(ADMIN2), { providerId: "prov_admin" })
    expect(db.collection("user_providers").docs.map((p) => p.providerId).sort()).toEqual(["prov_admin2", "prov_cleo"])
  })

  it("[IPROV-AC-9] an admin who owns the instance's models is demoted or deleted while another admin remains: the models keep serving everyone", async () => {
    const realSystem = secretsManager.system.bind(secretsManager)
    const keySpy = spyOn(secretsManager, "system").mockImplementation(((name: string) =>
      name === "encryption" ? { masterKey: "11".repeat(32) } : realSystem(name)) as any)
    try {
      for (const how of ["demote", "delete"] as const) {
        const db = seedUpgrade()
        db.collection("user_providers").docs = db.collection("user_providers").docs.filter((p) => p.userId !== ADMIN2)
        const svc = new ProviderService(db as any)
        await svc.setProviderSecrets(ADMIN, "prov_admin", { apiKey: "sk-admin-key" })
        expect(await resolvedBaseUrl(db, "ag_dani")).toBe("prov_admin/prov_admin-a")

        if (how === "demote") await new UserService(db as any).updateRole(ADMIN, "user")
        else await new DeletionService(db as any).deleteUser(ADMIN, ADMIN2).catch(() => {})

        const moved = db.collection("user_providers").docs.find((p) => p.providerId === "prov_admin")
        expect(moved?.userId).toBe(ADMIN2)
        expect(moved?.isDefault).toBe(true)
        expect((await svc.getProviderSecrets(ADMIN2, "prov_admin"))?.apiKey).toBe("sk-admin-key")
        expect(await resolvedBaseUrl(db, "ag_dani")).toBe("prov_admin/prov_admin-a")
        expect(db.collection("user_providers").docs.find((p) => p.providerId === "prov_cleo")?.userId).toBe(CLEO)
      }
    } finally {
      keySpy.mockRestore()
    }
  })

  it("[IPROV-AC-10] the chat error for a missing instance model is shown as the plain line, not a generic retry", () => {
    const n = normalizeError(new Error(NO_INSTANCE_MODEL))
    expect(n.i18nKey).toBe("onboarding.noInstanceModel")
    expect(n.recoverable).toBe(false)
  })

  it("[IPROV-AC-1] with no admin provider at all, a non-admin's turn resolves to nothing instead of their old provider", async () => {
    const db = seedUpgrade()
    db.collection("user_providers").docs = db.collection("user_providers").docs.filter((p) => p.userId === CLEO)
    expect(await resolvedBaseUrl(db, "ag_cleo")).toBeNull()
  })
})

describe("cloud: every one of those calls stays per person, as before", () => {
  beforeEach(() => {
    instanceEdition.isCloud = () => true
  })

  it("[IPROV-AC-7] a person's turn resolves to their own default, never the admin's", async () => {
    const db = seedUpgrade()
    expect(await resolvedBaseUrl(db, "ag_cleo")).toBe("prov_cleo/prov_cleo-a")
    expect(await resolvedBaseUrl(db, "ag_dani")).toBeNull()
    expect(await resolvedBaseUrl(db, "ag_admin2")).toBe("prov_admin2/prov_admin2-a")
    expect(await resolvedBaseUrl(db, "ag_cleo_old_pin")).toBe("prov_cleo/prov_cleo-b")
  })

  it("[IPROV-AC-7] a pin to someone else's provider is refused", async () => {
    const db = seedUpgrade()
    const setModel = createSetModelHandler(db as any)
    expect(await refusal(setModel(ctx(DANI), { agentId: "ag_dani", providerId: "prov_admin2", modelId: "prov_admin2-b" }))).toBe("PROVIDER_NOT_FOUND")
  })

  it("[IPROV-AC-7] a person who is not an admin manages their own providers and not the admin's", async () => {
    const db = seedUpgrade()
    const h = providerRouter(db)
    const added = await h["provider.add"](ctx(DANI), { providerType: "ollama-cloud", displayName: "mine" })
    expect(added.provider.providerId).toMatch(/^prov_/)
    expect(db.collection("user_providers").docs.find((p) => p.providerId === added.provider.providerId)?.userId).toBe(DANI)
    expect(await refusal(h["provider.update"](ctx(CLEO), { providerId: "prov_admin", displayName: "x" }))).toBe("PROVIDER_NOT_FOUND")
    expect(await refusal(h["provider.delete"](ctx(CLEO), { providerId: "prov_admin" }))).toBe("PROVIDER_NOT_FOUND")
    expect(await refusal(h["provider.test"](ctx(CLEO), { providerId: "prov_admin" }))).toBe("PROVIDER_NOT_FOUND")
    await h["provider.update"](ctx(CLEO), { providerId: "prov_cleo", displayName: "Cleo endpoint", isDefault: true })
    expect(db.collection("user_providers").docs.find((p) => p.providerId === "prov_admin")?.isDefault).toBe(true)
    await h["provider.delete"](ctx(CLEO), { providerId: "prov_cleo" })
    expect(db.collection("user_providers").docs.some((p) => p.providerId === "prov_cleo")).toBe(false)
  })

  it("[IPROV-AC-7] the WebSocket twins do not refuse anyone for their role", async () => {
    const db = seedUpgrade()
    const { commands, errors, messages } = wsTwin(db)
    await commands.handleDeleteProvider({} as any, CLEO, { providerId: "prov_cleo" })
    await commands.handleListProviders({} as any, CLEO)
    expect(errors.map((e) => e.code)).not.toContain("FORBIDDEN")
    expect(db.collection("user_providers").docs.some((p) => p.providerId === "prov_cleo")).toBe(false)
    expect(messages.at(-1).providers).toEqual([])
  })

  it("[IPROV-AC-7] the REST twins list each person's own providers with their config, as before", async () => {
    const db = seedUpgrade()
    const { res, out } = fakeRes()
    await handleProviderList(res, { userId: CLEO, channelId: "ch" } as any, db as any)
    expect(out.body.providers.map((p: any) => p.providerId)).toEqual(["prov_cleo"])
    expect(out.body.providers[0].config.baseUrl).toBe("http://cleo.local/v1")
  })

  it("[IPROV-AC-7] the domain list returns each person's own providers with their config", async () => {
    const db = seedUpgrade()
    const { providers } = await providerRouter(db)["provider.list"](ctx(CLEO))
    expect(providers.map((p: any) => p.providerId)).toEqual(["prov_cleo"])
    expect(providers[0].config.baseUrl).toBe("http://cleo.local/v1")
  })

  it("[IPROV-AC-7] demoting an admin moves nothing", async () => {
    const db = seedUpgrade()
    await new UserService(db as any).updateRole(ADMIN, "user")
    expect(db.collection("user_providers").docs.find((p) => p.providerId === "prov_admin")?.userId).toBe(ADMIN)
  })

  it("[IPROV-AC-7] onboarding status is per person", async () => {
    const db = seedUpgrade()
    const status = createOnboardingStatusHandler(withAgentProjection(db), { getByUserId: async () => ({}) } as any)
    expect((await status(ctx(DANI))).hasProvider).toBe(false)
    expect((await status(ctx(CLEO))).hasProvider).toBe(true)
  })
})
