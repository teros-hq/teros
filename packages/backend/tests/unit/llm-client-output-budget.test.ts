import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { getProviderAdapterRegistry, LLMClientFactory } from "@teros/core"
import { InMemoryDb } from "./_in-memory-db"
import { ProviderService, type UserProviderRecord } from "../../src/services/provider-service"
import { InternalLLMService } from "../../src/services/internal-llm-service"
import { createLLMClientManager } from "../../src/handlers/message/llm-client-manager"

const MODEL_MAX_OUTPUT = 32_768
const BACKGROUND_BUDGET = 1_000

let createSpy: ReturnType<typeof spyOn> | undefined
let createdConfigs: any[] = []
let streamed: any[] = []

function stubFactory(): void {
  createdConfigs = []
  streamed = []
  createSpy = spyOn(LLMClientFactory, "create").mockImplementation((async (config: any) => {
    createdConfigs.push(config)
    return {
      config,
      getProviderInfo: () => ({ name: config.provider }),
      streamMessage: async (opts: any) => {
        streamed.push(opts)
        opts.callbacks?.onText?.("Un titulo corto")
      },
    }
  }) as any)
}

function clientBudget(config: any): number | undefined {
  const block = Object.values(config).find((v: any) => v && typeof v === "object" && "maxTokens" in v) as any
  return block?.maxTokens
}

const chatConfig = (provider: string, maxTokens: number | undefined) =>
  ({
    modelId: "glm-5.3",
    provider,
    modelString: "glm-5.3",
    temperature: 0.7,
    maxTokens,
    providerConfig: { baseUrl: "http://127.0.0.1:8000/v1", accountId: "acc" },
    compaction: { triggerAt: 0, targetSize: 0, protectRecent: 0 },
  }) as any

const credentials = (providerType: string) =>
  ({ providerId: "prov_person", providerType, apiKey: "test-key" }) as any

const personProvider = (): UserProviderRecord => ({
  providerId: "prov_person",
  userId: "user_marius",
  providerType: "openai-compatible",
  displayName: "Helmcode via compatible",
  config: { baseUrl: "http://127.0.0.1:8000/v1" },
  models: [
    {
      modelId: "glm-5.3",
      modelString: "glm-5.3",
      capabilities: { streaming: true, tools: true, vision: false, thinking: true, reasoningLevel: 0 },
      context: { maxTokens: 200_000, maxOutputTokens: MODEL_MAX_OUTPUT },
    },
  ],
  defaultModelId: "glm-5.3",
  isDefault: true,
  priority: 100,
  status: "active",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
})

beforeEach(() => {
  createLLMClientManager().clearAllCache()
  stubFactory()
})

afterEach(() => {
  createSpy?.mockRestore()
  createSpy = undefined
  createLLMClientManager().clearAllCache()
})

describe("a background task never sets the output budget of a chat turn", () => {
  it("after a chat title ran, the chat client keeps the model's maxOutputTokens and the title keeps its own budget", async () => {
    const db = new InMemoryDb()
    db.seed("user_providers", [personProvider()])
    const internal = new InternalLLMService(db as any, new ProviderService(db as any), {
      edition: "self-hosted",
      userId: "user_marius",
    })

    expect(await internal.generateChannelName([{ role: "user", text: "hola" }])).toBe("Un titulo corto")
    expect(streamed[0].maxTokens).toBe(500)

    const chat: any = await createLLMClientManager().getClient(
      chatConfig("openai-compatible", MODEL_MAX_OUTPUT),
      credentials("openai-compatible"),
    )

    expect(clientBudget(chat.config)).toBe(MODEL_MAX_OUTPUT)
    for (const config of createdConfigs) {
      expect(clientBudget(config)).toBe(MODEL_MAX_OUTPUT)
    }
  })

  const providers = getProviderAdapterRegistry()
    .ids()
    .filter((id) => id !== "teros")

  for (const provider of providers) {
    it(`${provider}: a client built with a small budget is not reused for a larger one`, async () => {
      const manager = createLLMClientManager()

      const background: any = await manager.getClient(
        chatConfig(provider, BACKGROUND_BUDGET),
        credentials(provider),
      )
      const chat: any = await manager.getClient(chatConfig(provider, MODEL_MAX_OUTPUT), credentials(provider))
      const chatAgain = await manager.getClient(chatConfig(provider, MODEL_MAX_OUTPUT), credentials(provider))

      expect(background).not.toBeNull()
      expect(chat).not.toBe(background)
      expect(chatAgain).toBe(chat)
      expect(clientBudget(background.config)).toBe(BACKGROUND_BUDGET)
      expect(clientBudget(chat.config)).toBe(MODEL_MAX_OUTPUT)
    })
  }
})
