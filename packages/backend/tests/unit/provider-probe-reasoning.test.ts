import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test"
import { LLMClientFactory } from "@teros/core"
import { isCloudEdition } from "@teros/shared"
import { PROVIDER_PROBE_MAX_TOKENS, PROVIDER_PROBE_REASONING_MAX_TOKENS, ProviderService } from "../../src/services/provider-service"
import { InMemoryDb } from "./_in-memory-db"

const tagEntry = (name: string) => ({
  name,
  model: name,
  size: 1_000,
  details: { family: "llama", parameter_size: "13B", quantization_level: "Q4_K_M" },
})

const CAPABILITIES: Record<string, string[]> = {
  "nollama/mythomax-l2-13b:Q4_K_M": ["completion"],
  "qwen3-coder:30b": ["completion", "tools"],
}

const originalFetch = globalThis.fetch
afterAll(() => {
  globalThis.fetch = originalFetch
})

/** Stub the daemon: /api/tags lists mythomax first, /api/show answers per model. */
function stubOllamaDaemon(): void {
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input)
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
    if (url.endsWith("/api/tags")) {
      return json({ models: Object.keys(CAPABILITIES).map(tagEntry) })
    }
    if (url.endsWith("/api/show")) {
      const { model } = JSON.parse(String(init?.body ?? "{}"))
      return json({ capabilities: CAPABILITIES[model] })
    }
    return new Response("not found", { status: 404 })
  }) as typeof fetch
}

async function makeOllamaProvider(db: InMemoryDb) {
  const svc = new ProviderService(db as any)
  const provider = await svc.addProvider("user_oll", {
    providerType: "ollama",
    displayName: "Ollama Local",
    config: { baseUrl: "http://localhost:11434" },
  })
  return { svc, provider }
}

describe("The onboarding probe and reasoning models", () => {
  let createSpy: ReturnType<typeof spyOn> | undefined
  afterEach(() => createSpy?.mockRestore())

  function fakeClient(stream: (opts: any, call: number) => Promise<void>) {
    const seen: any[] = []
    createSpy = spyOn(LLMClientFactory, "create").mockImplementation((async () => ({
      getProviderInfo: () => ({ provider: "ollama" }),
      streamMessage: async (opts: any) => {
        seen.push(opts)
        await stream(opts, seen.length)
      },
    })) as any)
    return seen
  }

  it("asks once more with room to think when the short probe comes back empty", async () => {
    if (isCloudEdition()) return
    stubOllamaDaemon()
    const seen = fakeClient(async (opts, call) => {
      if (call === 2) opts.callbacks.onText("Hi, I'm Iria.")
    })
    const db = new InMemoryDb()
    const { svc, provider } = await makeOllamaProvider(db)

    const result = await svc.testProvider(provider.providerId, { probe: true })

    expect(seen.map((o) => o.maxTokens)).toEqual([PROVIDER_PROBE_MAX_TOKENS, PROVIDER_PROBE_REASONING_MAX_TOKENS])
    expect(seen[1].tools).toHaveLength(1)
    expect(result).toMatchObject({ ok: true, reply: "Hi, I'm Iria." })
  })

  it("still fails when the second probe is empty too", async () => {
    if (isCloudEdition()) return
    stubOllamaDaemon()
    const seen = fakeClient(async () => {})
    const db = new InMemoryDb()
    const { svc, provider } = await makeOllamaProvider(db)

    const result = await svc.testProvider(provider.providerId, { probe: true })

    expect(seen).toHaveLength(2)
    expect(result).toMatchObject({ ok: false, error: "The model returned an empty answer" })
  })

  it("does not ask twice when the first probe answers", async () => {
    stubOllamaDaemon()
    const seen = fakeClient(async (opts) => opts.callbacks.onText("Hola."))
    const db = new InMemoryDb()
    const { svc, provider } = await makeOllamaProvider(db)

    await svc.testProvider(provider.providerId, { probe: true })

    expect(seen).toHaveLength(1)
    expect(seen[0].maxTokens).toBe(PROVIDER_PROBE_MAX_TOKENS)
  })
})
