import { afterEach, describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import type { SecretsManager } from "../../src/secrets/secrets-manager"
import "../../src/mca-actions"
import { initializeMemoryDatastore } from "../../src/mca-actions/memory"
import { isMemoryConfigured, readMemorySettings } from "../../src/mca-actions/memory-settings"

type MemorySecrets = Pick<SecretsManager, "mca">

function secretsWith(record: Record<string, unknown> | undefined): MemorySecrets {
  return {
    mca: (_mcaId: string) => record,
  } as unknown as MemorySecrets
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

describe("memory not configured", () => {
  it("sin archivo de credenciales no está configurada (los hooks no se adjuntan)", () => {
    expect(isMemoryConfigured(undefined)).toBe(false)
    expect(isMemoryConfigured(secretsWith(undefined))).toBe(false)
  })

  it("sin embeddings (ni API key ni base URL) no está configurada", () => {
    expect(isMemoryConfigured(secretsWith({ qdrantUrl: "http://qdrant:6333" }))).toBe(false)
    expect(
      isMemoryConfigured(secretsWith({ embeddingsModel: "nomic-embed-text", vectorSize: 768 })),
    ).toBe(false)
  })

  it("sin qdrantUrl usa el Qdrant por defecto cuando el resto está configurado", () => {
    const settings = readMemorySettings(secretsWith({ openaiApiKey: "sk-test" }))
    expect(settings?.qdrantUrl).toBe("http://qdrant:6333")
    expect(isMemoryConfigured(secretsWith({ openaiApiKey: "sk-test" }))).toBe(true)
  })

  it("con embeddingsBaseUrl está configurada aunque no haya OpenAI key", () => {
    expect(
      isMemoryConfigured(
        secretsWith({
          embeddingsBaseUrl: "http://host.docker.internal:11434/v1",
          embeddingsModel: "nomic-embed-text",
          vectorSize: 768,
        }),
      ),
    ).toBe(true)
  })

  it("con qdrantUrl y openaiApiKey está configurada aunque no haya qdrantApiKey", () => {
    expect(
      isMemoryConfigured(
        secretsWith({ qdrantUrl: "http://qdrant:6333", openaiApiKey: "sk-test" }),
      ),
    ).toBe(true)
  })

  it("inicializar sin credenciales (ni sin API key de Qdrant) no abre el datastore", () => {
    expect(() => initializeMemoryDatastore(undefined)).toThrow(/not configured/i)
    expect(() => initializeMemoryDatastore(secretsWith(undefined))).toThrow(/not configured/i)
  })

  it.if(!isCloudEdition())("construye el cliente Qdrant sin api key cuando la credencial no la trae", async () => {
    const calls: Array<{ url: string; apiKey: string | null }> = []
    globalThis.fetch = (async (input: unknown, init?: { headers?: HeadersInit }) => {
      calls.push({
        url: String(input),
        apiKey: new Headers(init?.headers).get("api-key"),
      })
      return new Response(
        JSON.stringify({ result: { collections: [] }, status: "ok", time: 0 }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    }) as unknown as typeof fetch

    initializeMemoryDatastore(
      secretsWith({ qdrantUrl: "http://qdrant:6333", qdrantApiKey: "", openaiApiKey: "sk-test" }),
    )

    const { getQdrant } = await import("@teros/shared/memory/qdrant-client")
    await getQdrant().getCollections()

    expect(calls.length).toBeGreaterThan(0)
    expect(calls.some((c) => c.url.startsWith("http://qdrant:6333/collections"))).toBe(true)
    for (const call of calls) {
      expect(call.apiKey).toBeNull()
    }
  })

  it.if(isCloudEdition())("en la nube exige qdrantUrl, qdrantApiKey y openaiApiKey, como dev", () => {
    expect(() =>
      initializeMemoryDatastore(
        secretsWith({ qdrantUrl: "http://qdrant:6333", qdrantApiKey: "", openaiApiKey: "sk-test" }),
      ),
    ).toThrow("qdrantUrl, qdrantApiKey and openaiApiKey are required")
    expect(() => initializeMemoryDatastore(secretsWith({ embeddingsBaseUrl: "http://ollama:11434/v1" }))).toThrow(
      "qdrantUrl, qdrantApiKey and openaiApiKey are required",
    )
  })
})
