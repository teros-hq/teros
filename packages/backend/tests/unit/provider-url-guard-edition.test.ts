import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { createDiscoverModelsHandler } from "../../src/handlers/domains/provider/discover"
import { ProviderService } from "../../src/services/provider-service"
import { InMemoryDb } from "./_in-memory-db"

const metadataProvider = {
  providerType: "openai-compatible",
  displayName: "x",
  config: { baseUrl: "http://169.254.169.254/v1" },
} as any

describe(`provider URL guard per edition (${isCloudEdition() ? "cloud" : "self-hosted"})`, () => {
  it("provider.add: the cloud stores any base URL as origin/dev does; self-hosted refuses a metadata address", async () => {
    const db = new InMemoryDb()
    const svc = new ProviderService(db as any)
    const result = await svc.addProvider("user_1", metadataProvider).catch((e) => e)
    const stored = await db.collection("user_providers").find({}).toArray()
    if (isCloudEdition()) {
      expect(result?.code).toBeUndefined()
      expect(stored).toHaveLength(1)
    } else {
      expect(result?.code).toBe("PROVIDER_URL_NOT_ALLOWED")
      expect(stored).toHaveLength(0)
    }
  })

  it("provider.discover, new in this work, refuses private addresses on the cloud and metadata on self-hosted", async () => {
    const handler = createDiscoverModelsHandler(new ProviderService(new InMemoryDb() as any))
    const privateResult: any = await handler({ userId: "user_1" } as any, {
      providerType: "openai-compatible",
      baseUrl: "http://127.0.0.1:9/v1",
    })
    const metadataResult: any = await handler({ userId: "user_1" } as any, {
      providerType: "openai-compatible",
      baseUrl: "http://169.254.169.254/latest/meta-data?",
    })
    expect(metadataResult.ok).toBe(false)
    if (isCloudEdition()) {
      expect(privateResult.error).toContain("private or internal")
      expect(metadataResult.error).toContain("private or internal")
    } else {
      expect(privateResult.error ?? "").not.toContain("private or internal")
      expect(metadataResult.error).toContain("link-local")
    }
  })
})
