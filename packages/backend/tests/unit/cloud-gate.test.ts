import { describe, expect, it, mock } from "bun:test"
import { isCloudEdition, NOT_AVAILABLE_IN_EDITION, type WsHandler, type WsHandlerContext } from "@teros/shared"
import type { IncomingMessage, ServerResponse } from "http"
import { register as registerProviders } from "../../src/handlers/domains/provider"
import { catalogOrProviderLookup } from "../../src/handlers/domains/agent/assert-model-in-catalog"
import { createProviderCommands } from "../../src/handlers/websocket/provider-commands"
import { createGenerateProfileHandler } from "../../src/handlers/domains/agent/generate-profile"
import { InternalLLMService } from "../../src/services/internal-llm-service"
import { resolveCoreType } from "../../src/services/agent-provisioning-service"
import { TranscriptionProviderFactory } from "../../src/services/transcription/TranscriptionProviderFactory"
import { createHttpHandler } from "../../src/bootstrap/http-server"
import { secrets } from "../../src/secrets/secrets-manager"
import { InMemoryDb } from "./_in-memory-db"

const cloud = isCloudEdition()
const ctx = { userId: "user_1", sessionId: "s", connectionId: "c" } as unknown as WsHandlerContext

function fakeRouter() {
  const handlers = new Map<string, WsHandler<any, any>>()
  return {
    handlers,
    register(action: string, handler: WsHandler<any, any>) {
      handlers.set(action, handler)
    },
  }
}

describe(`cloud gate (${cloud ? "cloud" : "self-hosted"})`, () => {
  it("C-1 provider.discover: the cloud refuses it before any query; self-hosted runs it", async () => {
    const router = fakeRouter()
    const queried: string[] = []
    const db = new InMemoryDb()
    const watched = new Proxy(db as any, {
      get(target, prop, receiver) {
        if (prop === "collection") return (name: string) => (queried.push(name), target.collection(name))
        return Reflect.get(target, prop, receiver)
      },
    })
    const discover = mock(async () => ({ models: [], otherModels: [] }))
    registerProviders(router as any, {
      db: watched,
      providerService: { discoverOpenAICompatibleCatalog: discover } as any,
    })
    const call = router.handlers.get("provider.discover")!(ctx, {
      providerType: "openai-compatible",
      baseUrl: "https://api.example.test/v1",
    })
    if (cloud) {
      expect((await call.catch((e: any) => e)).code).toBe(NOT_AVAILABLE_IN_EDITION)
      expect(queried).toEqual([])
      expect(discover).not.toHaveBeenCalled()
    } else {
      expect(await call).toEqual({ ok: true, models: [], otherModels: [] })
      expect(discover).toHaveBeenCalledTimes(1)
    }
  })

  it("C-2 a model listed only by the person's openai-compatible provider: the cloud refuses the pin as dev, self-hosted accepts it", async () => {
    const db = new InMemoryDb()
    await db.collection("user_providers").insertOne({
      providerId: "prov_1",
      userId: "user_1",
      providerType: "openai-compatible",
      models: [{ modelId: "openai-compatible-glm5-3", modelString: "glm5.3" }],
    })
    const found = await catalogOrProviderLookup(db as any, "prov_1", "user_1")("openai-compatible-glm5-3")
    if (cloud) expect(found).toBeNull()
    else expect(found).toEqual({ modelId: "openai-compatible-glm5-3", modelString: "glm5.3" })
  })

  it("C-3 legacy add_provider: an openai-compatible key is dropped and the endpoint tested at once on the cloud, as dev", async () => {
    const providerService = {
      addProvider: mock(async () => ({ providerId: "prov_new", providerType: "openai-compatible", displayName: "C", status: "active", priority: 0 })),
      testProvider: mock(async () => ({ ok: true, models: [] })),
      setProviderSecrets: mock(async () => {}),
    }
    const commands = createProviderCommands({
      db: new InMemoryDb() as any,
      providerService: providerService as any,
      sendMessage: mock(() => {}),
      sendError: mock(() => {}),
    } as any)
    await commands.handleAddProvider({ readyState: 1, send() {} } as any, "user_1", {
      providerType: "openai-compatible",
      displayName: "C",
      config: { baseUrl: "https://api.example.test/v1" },
      auth: { apiKey: "sk-test" },
    } as any)
    if (cloud) expect(providerService.setProviderSecrets).not.toHaveBeenCalled()
    else expect(providerService.setProviderSecrets).toHaveBeenCalledWith("user_1", "prov_new", { apiKey: "sk-test" })
    expect(providerService.testProvider).toHaveBeenCalledTimes(1)
  })

  it("C-21 agent.generate-profile: the cloud keeps one internal LLM service per handler, as dev", async () => {
    const db = new InMemoryDb()
    await db.collection("agent_cores").insertOne({ coreType: resolveCoreType(undefined), status: "active", name: "Core", fullName: "Core", personality: ["calm"], capabilities: ["chat"] })
    const seen: unknown[] = []
    const real = InternalLLMService.prototype.generateText
    InternalLLMService.prototype.generateText = async function (this: unknown) {
      seen.push(this)
      return JSON.stringify({ fullName: "Ada Lovelace", name: "Ada", role: "r", intro: "i" })
    }
    try {
      const handler = createGenerateProfileHandler(db as any, {} as any)
      await handler(ctx, {}).catch(() => null)
      await handler(ctx, {}).catch(() => null)
    } finally {
      InternalLLMService.prototype.generateText = real
    }
    expect(seen).toHaveLength(2)
    if (cloud) expect(seen[0]).toBe(seen[1])
    else expect(seen[0]).not.toBe(seen[1])
  })

  it("transcription.json nested whisper settings: the cloud ignores them, as dev", () => {
    const sm = {
      system: (name: string) =>
        name === "transcription"
          ? { provider: "whisper", whisper: { model: "Systran/faster-whisper-small", baseUrl: "http://whisper.test/v1" } }
          : name === "openai"
            ? { apiKey: "sk-test" }
            : undefined,
    }
    const info = TranscriptionProviderFactory.create(sm as any, { provider: "whisper" }).getProviderInfo()
    expect(info.model).toBe(cloud ? "whisper-1" : "Systran/faster-whisper-small")
  })

  it("C-23 GET /api/sign-up-status: answered on self-hosted, falls through on the cloud as on dev", async () => {
    const passthrough = { handleRoute: async () => false }
    const handlers = new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => (prop === "rateLimiter" || prop === "metricsRoute" || prop === "billingWebhook" ? undefined : passthrough),
    })
    const handle = createHttpHandler(handlers as any)
    const res = {
      statusCode: 0,
      body: "",
      headers: {} as Record<string, unknown>,
      setHeader(k: string, v: unknown) {
        this.headers[k] = v
      },
      getHeader(k: string) {
        return this.headers[k]
      },
      writeHead(status: number) {
        this.statusCode = status
        return this
      },
      end(chunk?: string) {
        this.body += chunk ?? ""
      },
    }
    const req = { url: "/api/sign-up-status", method: "GET", headers: {}, socket: { remoteAddress: "127.0.0.1" } }
    const internals = secrets as unknown as { loaded: boolean }
    const wasLoaded = internals.loaded
    internals.loaded = true
    try {
      await handle(req as unknown as IncomingMessage, res as unknown as ServerResponse).catch(() => null)
    } finally {
      internals.loaded = wasLoaded
    }
    if (cloud) expect(res.body).not.toContain("emailCode")
    else {
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.body)).toHaveProperty("emailCode")
    }
  })
})
