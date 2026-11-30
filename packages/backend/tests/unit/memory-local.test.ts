import { afterEach, describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  generateEmbedding,
  initializeOpenAI,
} from "@teros/shared/memory/embeddings"
import {
  EmbeddingsChangedError,
  ensureAgentCollections,
  initializeQdrant,
} from "@teros/shared/memory/qdrant-client"
import type { SecretsManager } from "../../src/secrets/secrets-manager"
import {
  DEFAULT_QDRANT_URL,
  getMemoryReadiness,
  readMemorySettings,
} from "../../src/mca-actions/memory-settings"

type MemorySecrets = Pick<SecretsManager, "mca">

function secretsWith(record: Record<string, unknown> | undefined): MemorySecrets {
  return {
    mca: (_mcaId: string) => record,
  } as unknown as MemorySecrets
}

interface CapturedRequest {
  url: string
  method: string
  body: unknown
  headers: Headers
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function captureRequest(input: unknown, init?: RequestInit): CapturedRequest {
  return {
    url: String(input),
    method: init?.method ?? "GET",
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    headers: new Headers(init?.headers),
  }
}

function stubFetch(
  handler: (request: CapturedRequest) => Response | Promise<Response>,
): CapturedRequest[] {
  const requests: CapturedRequest[] = []
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const request = captureRequest(input, init)
    requests.push(request)
    return handler(request)
  }) as unknown as typeof fetch
  return requests
}

function embeddingsResponse(embedding: number[]): Response {
  return json({
    object: "list",
    data: [{ object: "embedding", index: 0, embedding }],
    model: "stub",
    usage: { prompt_tokens: 1, total_tokens: 1 },
  })
}

function readinessFetch(embedding: number[]): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const request = captureRequest(input, init)
    if (request.url.endsWith("/collections")) {
      return json({ result: { collections: [] }, status: "ok", time: 0 })
    }
    return embeddingsResponse(embedding)
  }) as unknown as typeof fetch
}

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

describe("memory embeddings settings", () => {
  it("sin ajustes se comporta como hoy: OpenAI, text-embedding-3-small, 1536", async () => {
    const settings = readMemorySettings(secretsWith({ openaiApiKey: "sk-test" }))
    expect(settings?.embeddingsBaseUrl).toBeUndefined()
    expect(settings?.embeddingsModel).toBe(EMBEDDING_MODEL)
    expect(settings?.vectorSize).toBe(EMBEDDING_DIMENSIONS)
    expect(settings?.qdrantUrl).toBe(DEFAULT_QDRANT_URL)
    expect(settings?.qdrantApiKey).toBeUndefined()

    const requests = stubFetch(() => embeddingsResponse([0.1, 0.2]))
    initializeOpenAI("sk-test", { fetch: globalThis.fetch })
    await generateEmbedding("hola")

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe("https://api.openai.com/v1/embeddings")
    expect(requests[0].body).toMatchObject({
      model: "text-embedding-3-small",
      input: "hola",
      dimensions: 1536,
    })
    expect(requests[0].headers.get("authorization")).toBe("Bearer sk-test")
  })

  it("una base URL, modelo y tamaño propios llegan a la llamada de embeddings", async () => {
    const requests = stubFetch(() => embeddingsResponse(new Array(768).fill(0.01)))
    initializeOpenAI(undefined, {
      baseUrl: "http://host.docker.internal:11434/v1",
      model: "nomic-embed-text",
      dimensions: 768,
      fetch: globalThis.fetch,
    })
    await generateEmbedding("hola")

    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe("http://host.docker.internal:11434/v1/embeddings")
    expect(requests[0].body).toMatchObject({
      model: "nomic-embed-text",
      input: "hola",
      dimensions: 768,
    })
    expect(requests[0].headers.get("authorization")).toBe("Bearer not-needed")
  })

  it("el tamaño configurado se usa al crear las colecciones del agente", async () => {
    initializeQdrant({ url: DEFAULT_QDRANT_URL, vectorSize: 768 })
    const requests = stubFetch((request) => {
      if (request.method === "GET" && request.url.endsWith("/collections")) {
        return json({ result: { collections: [] }, status: "ok", time: 0 })
      }
      return json({ result: true, status: "ok", time: 0 })
    })

    await ensureAgentCollections("agent_cccc111122223333")

    const creations = requests.filter(
      (request) =>
        request.method === "PUT" &&
        /agent_cccc111122223333_(conversations|knowledge|tasks)$/.test(request.url),
    )
    expect(creations).toHaveLength(3)
    for (const creation of creations) {
      expect((creation.body as { vectors: { size: number } }).vectors.size).toBe(768)
    }
  })

  it.if(!isCloudEdition())("una colección existente con otro tamaño reporta embeddings changed sin borrar nada", async () => {
    initializeQdrant({ url: DEFAULT_QDRANT_URL, vectorSize: 768 })
    const names = [
      "agent_dddd111122223333_conversations",
      "agent_dddd111122223333_knowledge",
      "agent_dddd111122223333_tasks",
    ]
    const requests = stubFetch((request) => {
      if (request.method === "GET" && request.url.endsWith("/collections")) {
        return json({
          result: { collections: names.map((name) => ({ name })) },
          status: "ok",
          time: 0,
        })
      }
      return json({
        result: { config: { params: { vectors: { size: 1536 } } }, points_count: 4 },
        status: "ok",
        time: 0,
      })
    })

    let caught: unknown
    try {
      await ensureAgentCollections("agent_dddd111122223333")
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(EmbeddingsChangedError)
    expect((caught as EmbeddingsChangedError).code).toBe("EMBEDDINGS_CHANGED")
    expect((caught as Error).message).toMatch(/embeddings changed/i)
    expect((caught as Error).message).toContain("1536")
    expect((caught as Error).message).toContain("768")
    expect((caught as Error).message).toMatch(/not migrated/i)
    expect(requests.every((request) => request.method === "GET")).toBe(true)
  })

  it.if(isCloudEdition())("en la nube una colección existente no se consulta ni falla, como dev", async () => {
    initializeQdrant({ url: DEFAULT_QDRANT_URL, apiKey: "k" })
    const names = [
      "agent_eeee111122223333_conversations",
      "agent_eeee111122223333_knowledge",
      "agent_eeee111122223333_tasks",
    ]
    const requests = stubFetch((request) => {
      if (request.method === "GET" && request.url.endsWith("/collections")) {
        return json({ result: { collections: names.map((name) => ({ name })) }, status: "ok", time: 0 })
      }
      return json({ result: { config: { params: { vectors: { size: 768 } } } }, status: "ok", time: 0 })
    })

    await ensureAgentCollections("agent_eeee111122223333")

    expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(["GET /collections"])
  })
})

describe("memory readiness", () => {
  it("no configurada: no hay embeddings ni API key", async () => {
    const requests = stubFetch(() => json({}, 200))
    expect((await getMemoryReadiness(secretsWith({ qdrantUrl: DEFAULT_QDRANT_URL }))).state).toBe(
      "not-configured",
    )
    expect((await getMemoryReadiness(secretsWith(undefined))).state).toBe("not-configured")
    expect((await getMemoryReadiness(undefined)).state).toBe("not-configured")
    expect(requests).toHaveLength(0)
  })

  it("Qdrant no responde", async () => {
    const result = await getMemoryReadiness(secretsWith({ openaiApiKey: "sk-test" }), {
      fetch: (async () => {
        throw new Error("ECONNREFUSED")
      }) as unknown as typeof fetch,
    })
    expect(result.state).toBe("qdrant-unreachable")
    expect(result.reason).toContain(DEFAULT_QDRANT_URL)
  })

  it("embeddings con un tamaño distinto del configurado", async () => {
    const result = await getMemoryReadiness(
      secretsWith({
        openaiApiKey: "sk-test",
        embeddingsBaseUrl: "http://ollama:11434/v1",
        embeddingsModel: "nomic-embed-text",
        vectorSize: 768,
      }),
      {
        fetch: (async (input: unknown, init?: RequestInit) =>
          String(input).endsWith("/collections")
            ? json({ result: { collections: [] }, status: "ok", time: 0 })
            : embeddingsResponse(new Array(1536).fill(0.01))) as unknown as typeof fetch,
      },
    )
    expect(result.state).toBe("embeddings-size-mismatch")
    expect(result.reason).toContain("1536")
    expect(result.reason).toContain("768")
  })

  it("lista: Qdrant alcanzable y embeddings del tamaño configurado", async () => {
    const requests: CapturedRequest[] = []
    const result = await getMemoryReadiness(
      secretsWith({
        openaiApiKey: "sk-test",
        embeddingsBaseUrl: "http://ollama:11434/v1",
        embeddingsModel: "nomic-embed-text",
        vectorSize: 768,
      }),
      {
        fetch: (async (input: unknown, init?: RequestInit) => {
          const request = captureRequest(input, init)
          requests.push(request)
          if (request.url.endsWith("/collections")) {
            return json({ result: { collections: [] }, status: "ok", time: 0 })
          }
          return embeddingsResponse(new Array(768).fill(0.01))
        }) as unknown as typeof fetch,
      },
    )

    expect(result.state).toBe("ready")
    expect(result.reason).toContain("http://qdrant:6333")
    expect(result.reason).toContain("nomic-embed-text")
    expect(requests.map((request) => request.url)).toEqual([
      "http://qdrant:6333/collections",
      "http://ollama:11434/v1/embeddings",
    ])
    expect(requests[1].body).toEqual({ model: "nomic-embed-text", input: expect.any(String) })
    expect(requests[1].headers.get("authorization")).toBe("Bearer sk-test")
  })

  it("embeddings no devuelve un vector", async () => {
    const result = await getMemoryReadiness(secretsWith({ openaiApiKey: "sk-test" }), {
      fetch: (async (input: unknown, init?: RequestInit) =>
        String(input).endsWith("/collections")
          ? json({ result: { collections: [] }, status: "ok", time: 0 })
          : json({ error: "model not found" }, 404)) as unknown as typeof fetch,
    })
    expect(result.state).toBe("embeddings-unreachable")
    expect(result.reason).toContain("text-embedding-3-small")
  })

  it("usa el Qdrant y el endpoint por defecto cuando no se configuran", async () => {
    const result = await getMemoryReadiness(secretsWith({ openaiApiKey: "sk-test" }), {
      fetch: readinessFetch(new Array(EMBEDDING_DIMENSIONS).fill(0.01)),
    })
    expect(result.state).toBe("ready")
    expect(result.reason).toContain("http://qdrant:6333")
    expect(result.reason).toContain("text-embedding-3-small")
  })
})
