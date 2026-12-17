import { afterEach, describe, expect, it } from "bun:test"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { isCloudEdition } from "@teros/shared"
import type { SecretsManager } from "../../src/secrets/secrets-manager"
import "../../src/mca-actions"
import { cloudMemoryFromCredentials, initializeMemoryDatastore, _resetMemoryDatastoreForTests } from "../../src/mca-actions/memory"

type MemorySecrets = Pick<SecretsManager, "mca">

const secretsWith = (record: Record<string, unknown>): MemorySecrets =>
  ({ mca: (_mcaId: string) => record }) as unknown as MemorySecrets

const realSetting = process.env.TEROS_MEMORY_EMBEDDINGS
afterEach(() => {
  _resetMemoryDatastoreForTests()
  if (realSetting === undefined) delete process.env.TEROS_MEMORY_EMBEDDINGS
  else process.env.TEROS_MEMORY_EMBEDDINGS = realSetting
})

const endpointCreds = {
  qdrantUrl: "http://127.0.0.1:6301",
  openaiApiKey: "nan-test-key",
  embeddingsBaseUrl: "https://embeddings.example.test/v1",
  embeddingsModel: "qwen3-embedding",
  vectorSize: 1024,
}

describe("EMBED-REQ-3 memory embeddings from the credentials on the cloud edition", () => {
  it("[EMBED-AC-3] only the value credentials turns the setting on", () => {
    expect(cloudMemoryFromCredentials(undefined)).toBe(false)
    expect(cloudMemoryFromCredentials("")).toBe(false)
    expect(cloudMemoryFromCredentials("true")).toBe(false)
    expect(cloudMemoryFromCredentials("credentials")).toBe(true)
    expect(cloudMemoryFromCredentials(" credentials ")).toBe(true)
  })

  it.if(isCloudEdition())("[EMBED-AC-3] unset, the cloud edition still refuses credentials without a Qdrant key", () => {
    delete process.env.TEROS_MEMORY_EMBEDDINGS
    expect(() => initializeMemoryDatastore(secretsWith(endpointCreds))).toThrow(
      "qdrantUrl, qdrantApiKey and openaiApiKey are required",
    )
  })

  it.if(isCloudEdition())("[EMBED-AC-3] set, the cloud edition opens memory on the configured endpoint, model and size", async () => {
    process.env.TEROS_MEMORY_EMBEDDINGS = "credentials"
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    const server = createServer((req, res) => {
      let raw = ""
      req.on("data", (c) => (raw += c))
      req.on("end", () => {
        calls.push({ url: String(req.url), body: JSON.parse(raw || "{}") })
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify({ object: "list", data: [{ object: "embedding", index: 0, embedding: new Array(1024).fill(0.1) }], model: "qwen3-embedding" }))
      })
    })
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`

    // A successful init sets the module's `memoryInitialized`, and every later
    // call then returns early. Bun runs all test files in one process, so on
    // the shared module this left memory "initialized" for the rest of the
    // suite and broke memory-not-configured when it ran after this file.
    // Initialize a separate copy of the module (bun keys modules by specifier,
    // query included) so the shared one stays untouched.
    const isolated = "../../src/mca-actions/memory?isolated-success-init"
    const { initializeMemoryDatastore: initializeIsolated } = (await import(isolated)) as typeof import("../../src/mca-actions/memory")
    initializeIsolated(secretsWith({ ...endpointCreds, embeddingsBaseUrl: baseUrl }))
    const { generateEmbedding } = await import("@teros/shared/memory/embeddings")
    const vector = await generateEmbedding("hello")
    server.close()

    expect(vector).toHaveLength(1024)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe("/v1/embeddings")
    expect(calls[0].body).toMatchObject({ model: "qwen3-embedding", dimensions: 1024, input: "hello", encoding_format: "float" })
  })
})
