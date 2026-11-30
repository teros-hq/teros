/**
 * Internal tasks per edition (ILT).
 *
 * The small automatic things — chat titles, suggested prompts, new-chat
 * letters, agent profiles, transcript cleaning, summaries — run outside a chat
 * turn. On the cloud edition they keep the credential-free Teros provider on
 * size S. On the self-hosted edition they run on the default provider and
 * model of the person the task is for, resolved like a chat, and are skipped
 * quietly when that person has no working provider.
 *
 * @spec ILT-REQ-1, ILT-REQ-2, ILT-REQ-3, ILT-REQ-4
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { LLMClientFactory } from "@teros/core"
import { InMemoryDb } from "./_in-memory-db"
import {
  ProviderService,
  type ProviderModel,
  type UserProviderRecord,
} from "../../src/services/provider-service"
import { InternalLLMService } from "../../src/services/internal-llm-service"
import { TerosGuardService } from "../../src/services/teros-guard-service"
import { createLLMClientManager } from "../../src/handlers/message/llm-client-manager"
import { secrets as secretsManager } from "../../src/secrets/secrets-manager"
import { DEFAULT_TEROS_SIZES, terosProviderAvailable } from "../../src/models/providers/teros"

const SYSTEM_USER_ID = "system"
const PERSON_ID = "user_marius"

const providerModel = (modelId: string, modelString: string): ProviderModel => ({
  modelId,
  modelString,
  capabilities: { streaming: true, tools: true, vision: false, thinking: false, reasoningLevel: 0 },
  context: { maxTokens: 128_000, maxOutputTokens: 8_000 },
})

/** The person's own provider: an OpenAI-compatible endpoint with a pinned model. */
const personProvider = (): UserProviderRecord => ({
  providerId: "prov_person_default",
  userId: PERSON_ID,
  providerType: "openai-compatible",
  displayName: "My endpoint",
  config: { baseUrl: "http://127.0.0.1:8000/v1" },
  models: [providerModel("first-model", "first-model"), providerModel("pinned-model", "qwen3-coder:30b")],
  defaultModelId: "pinned-model",
  isDefault: true,
  priority: 100,
  status: "active",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
})

/** The `system` Teros provider a self-hosted install provisions at "Start chatting". */
const systemTerosProvider = (): UserProviderRecord => ({
  providerId: "prov_system_teros",
  userId: SYSTEM_USER_ID,
  providerType: "teros",
  displayName: "Teros",
  config: {},
  models: [providerModel("teros-l", "teros-l"), providerModel("teros-s", "teros-s")],
  defaultModelId: "teros-l",
  isDefault: true,
  priority: 100,
  status: "active",
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
})

// ─── Harness ─────────────────────────────────────────────────────────────────

const originalSystemSecret = secretsManager.system
let createSpy: ReturnType<typeof spyOn> | undefined
let createdConfigs: any[] = []
let streamed: any[] = []

/** Fake every client the LLM factory would build; record what it was asked for. */
function stubFactory(reply: string): void {
  createdConfigs = []
  streamed = []
  createSpy = spyOn(LLMClientFactory, "create").mockImplementation((async (config: any) => {
    createdConfigs.push(config)
    return {
      getProviderInfo: () => ({ name: config.provider, model: config.teros?.model }),
      streamMessage: async (opts: any) => {
        streamed.push(opts)
        opts.callbacks?.onText?.(reply)
      },
    }
  }) as any)
}

const makeService = (db: InMemoryDb, edition: "cloud" | "self-hosted", userId?: string) =>
  new InternalLLMService(db as any, new ProviderService(db as any), { edition, userId })

beforeEach(() => {
  createLLMClientManager().clearAllCache()
})

afterEach(() => {
  createSpy?.mockRestore()
  createSpy = undefined
  ;(secretsManager as any).system = originalSystemSecret
})

// ─── Cloud: unchanged ────────────────────────────────────────────────────────

describe.if(terosProviderAvailable())("cloud edition keeps the Teros provider", () => {
  it("[ILT-AC-1] the cloud edition runs an internal task on the system Teros provider, size S", async () => {
    stubFactory("Configurar el proveedor propio en Teros")
    ;(secretsManager as any).system = (name: string) =>
      name === "fireworks" ? { apiKey: "test-upstream-key" } : undefined

    const db = new InMemoryDb()
    db.seed("teros_provider_configs", [
      {
        _id: "cfg_default",
        isDefault: true,
        sizes: DEFAULT_TEROS_SIZES.sizes,
        failover: DEFAULT_TEROS_SIZES.failover,
        updatedAt: new Date("2026-11-21T00:00:00.000Z"),
      },
    ])
    // A person's own default provider must not divert a cloud internal task.
    db.seed("user_providers", [personProvider()])

    const service = makeService(db, "cloud")
    const title = await service.generateChannelName([{ role: "user", text: "no me funciona el proveedor" }])

    expect(title).toBe("Configurar el proveedor propio en Teros")
    expect(createdConfigs).toHaveLength(1)
    expect(createdConfigs[0].provider).toBe("teros")
    expect(createdConfigs[0].teros.model).toBe(DEFAULT_TEROS_SIZES.sizes.s.background.modelString)
    expect(streamed[0].lane).toBe("background")

    const providers = await db.collection("user_providers").find({}).toArray()
    const provisioned = providers.find((p: any) => p.userId === SYSTEM_USER_ID)
    expect(provisioned?.providerType).toBe("teros")
  })
})

// ─── Self-hosted: the person's own provider ──────────────────────────────────

describe("self-hosted edition uses the person's provider", () => {
  it("[ILT-AC-2] runs on the person's default provider and model, not the system Teros provider", async () => {
    stubFactory("Arreglar el proveedor propio de Teros")

    const db = new InMemoryDb()
    db.seed("user_providers", [systemTerosProvider(), personProvider()])

    const service = makeService(db, "self-hosted")
    const title = await service.generateChannelName([{ role: "user", text: "arregla mi proveedor" }])

    expect(title).toBe("Arreglar el proveedor propio de Teros")
    expect(createdConfigs).toHaveLength(1)
    expect(createdConfigs[0].provider).toBe("openai-compatible")
    expect(createdConfigs[0]["openai-compatible"].baseUrl).toBe("http://127.0.0.1:8000/v1")
    expect(streamed[0].lane).toBe("background")
  })

  it("[ILT-AC-4] the pinned model of an openai-compatible provider is the one used", async () => {
    stubFactory("Revisar el modelo fijado")

    const db = new InMemoryDb()
    db.seed("user_providers", [personProvider()])

    const service = makeService(db, "self-hosted")
    const title = await service.generateChannelName([{ role: "user", text: "que modelo uso" }])

    expect(title).toBe("Revisar el modelo fijado")
    expect(createdConfigs[0].provider).toBe("openai-compatible")
    expect(createdConfigs[0]["openai-compatible"].model).toBe("qwen3-coder:30b")
    expect(createdConfigs[0]["openai-compatible"].reasoningEffort).toBe("none")
  })

  it("[ILT-AC-2] a second person's task runs on that person's provider, not the first person's", async () => {
    stubFactory("Ordenar la cocina")

    const db = new InMemoryDb()
    const second: UserProviderRecord = {
      ...personProvider(),
      providerId: "prov_second",
      userId: "user_bea",
      config: { baseUrl: "http://127.0.0.1:9000/v1" },
      createdAt: "2026-11-02T00:00:00.000Z",
    }
    db.seed("user_providers", [personProvider(), second])

    const shared = makeService(db, "self-hosted")
    expect(shared.perPerson).toBe(true)
    const title = await shared.forUser("user_bea").generateChannelName([{ role: "user", text: "cocina" }])

    expect(title).toBe("Ordenar la cocina")
    expect(createdConfigs[0]["openai-compatible"].baseUrl).toBe("http://127.0.0.1:9000/v1")
    expect(makeService(db, "cloud").forUser("user_bea").perPerson).toBe(false)
  })

  it("[ILT-AC-3] with no working provider the task is skipped quietly, one debug line, no error", async () => {
    stubFactory("nunca")
    const errorSpy = spyOn(console, "error").mockImplementation(() => {})
    const debugSpy = spyOn(console, "debug").mockImplementation(() => {})

    const db = new InMemoryDb()
    const service = makeService(db, "self-hosted")

    try {
      expect(await service.generateChannelName([{ role: "user", text: "hola" }])).toBeNull()
      expect(await service.generateStructured("una carta")).toBeNull()
      expect(await service.generateText("un perfil")).toBe("")
      expect(await service.isAvailable()).toBe(false)

      expect(createSpy).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
      expect(debugSpy.mock.calls).toHaveLength(1)
    } finally {
      errorSpy.mockRestore()
      debugSpy.mockRestore()
    }
  })
})

// ─── The tool-call guard stays off on self-hosted ────────────────────────────

describe("the tool-call guard on self-hosted", () => {
  it("[ILT-AC-5] fails open without throwing and without an error log", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => {})

    const db = new InMemoryDb()
    const guard = new TerosGuardService(db as any, new ProviderService(db as any))

    try {
      const evaluation = await guard.evaluate({
        toolName: "gmail.send",
        appId: "mca.google.gmail",
        input: { to: "someone@example.com" },
        userRequest: "envía un correo",
        recentContext: "",
        lane: "background",
      })

      expect(evaluation.verdict).toBe("pass")
      expect(evaluation.failOpen).toBe(true)
      expect(evaluation.failReason).toBeTruthy()
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })
})
