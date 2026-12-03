import { afterAll, afterEach, describe, expect, it } from "bun:test"
import { clearVisionCatalog, ImagePipeline, setVisionCatalog } from "@teros/core"
import { MODEL_DEFINITIONS } from "../models/definitions"
import {
  getVisionCatalogRefreshFailures,
  loadVisionCatalog,
  startVisionCatalogSync,
} from "./vision-catalog-sync"

/** Minimal Db stand-in: collection('models').find().toArray() over the given rows. */
const fakeDb = (rows: unknown[]) =>
  ({ collection: () => ({ find: () => ({ toArray: async () => rows }) }) }) as never
const downDb = () =>
  ({
    collection: () => ({
      find: () => ({
        toArray: async () => {
          throw new Error("MongoServerSelectionError: connect ECONNREFUSED")
        },
      }),
    }),
  }) as never

describe("vision catalog sync (fail fast)", () => {
  afterEach(() => clearVisionCatalog())
  afterAll(() => clearVisionCatalog())

  it("seed catalog loads without contradictions and drives supportsVision", async () => {
    expect(await loadVisionCatalog(fakeDb(MODEL_DEFINITIONS))).toBe(MODEL_DEFINITIONS.length)
    const pipeline = new ImagePipeline({ allowedDomains: ["example.com"] })
    for (const m of MODEL_DEFINITIONS) {
      expect(pipeline.supportsVision(m.provider, m.modelString)).toBe(m.capabilities.vision)
      expect(ImagePipeline.supportsVision(m.provider, m.modelString)).toBe(m.capabilities.vision)
    }
  })

  it("Mongo down on the initial load → startVisionCatalogSync rejects (boot aborts)", async () => {
    await expect(startVisionCatalogSync(downDb())).rejects.toThrow(/ECONNREFUSED/)
  })

  it("row without a boolean capabilities.vision is a data error → throws, names the row", async () => {
    await expect(
      loadVisionCatalog(
        fakeDb([{ provider: "p", modelId: "m1", modelString: "x", capabilities: {} }]),
      ),
    ).rejects.toThrow(/x.*capabilities\.vision/)
    await expect(loadVisionCatalog(fakeDb([{ provider: "p", modelString: "y" }]))).rejects.toThrow(
      /y.*capabilities\.vision/,
    )
  })

  it("row without a string modelString throws", async () => {
    await expect(
      loadVisionCatalog(fakeDb([{ provider: "p", modelId: "m", capabilities: { vision: true } }])),
    ).rejects.toThrow(/modelString/)
  })

  it("row without a string provider throws, names the row", async () => {
    await expect(
      loadVisionCatalog(
        fakeDb([{ modelId: "m", modelString: "x", capabilities: { vision: true } }]),
      ),
    ).rejects.toThrow(/"m" has no string provider/)
  })

  it("contradictory rows for one (provider, modelString) key → throws, no ambiguous marker", async () => {
    await expect(
      loadVisionCatalog(
        fakeDb([
          { provider: "p", modelString: "dup", capabilities: { vision: true } },
          { provider: "p", modelString: "dup", capabilities: { vision: false } },
        ]),
      ),
    ).rejects.toThrow(/contradicts itself.*p:dup/)
  })

  it("a failed refresh keeps the previous snapshot and counts the failure", async () => {
    setVisionCatalog([{ provider: "p", modelString: "prev", vision: true }])
    const before = getVisionCatalogRefreshFailures()
    const { refreshVisionCatalogOnce } = await import("./vision-catalog-sync")
    await refreshVisionCatalogOnce(downDb())
    expect(getVisionCatalogRefreshFailures()).toBe(before + 1)
    expect(ImagePipeline.supportsVision("p", "prev")).toBe(true)
  })

  it("a failed load (bad row) does not replace the previous snapshot", async () => {
    setVisionCatalog([{ provider: "p", modelString: "prev", vision: true }])
    await expect(loadVisionCatalog(fakeDb([{ modelString: "z" }]))).rejects.toThrow()
    expect(ImagePipeline.supportsVision("p", "prev")).toBe(true)
  })
})
