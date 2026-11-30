import { describe, expect, it } from "bun:test"
import { catalogOrphanModelIds, MODEL_DEFINITIONS } from "../../src/scripts/sync-models"

describe("sync-models orphan cleanup", () => {
  it("self-hosted keeps the models a Custom (OpenAI-compatible) provider discovered when it was added", () => {
    const discovered = [
      { modelId: "openai-compatible-glm5-3" },
      { modelId: "openai-compatible-deepseek-v4-flash" },
    ]
    expect(catalogOrphanModelIds("openai-compatible", discovered, MODEL_DEFINITIONS, false)).toEqual([])
  })

  it("still removes ids the catalog dropped from a catalog-backed provider", () => {
    const anthropic = MODEL_DEFINITIONS.find((m) => m.provider === "anthropic")
    if (!anthropic) throw new Error("fixture: no anthropic model in the catalog")
    const models = [{ modelId: anthropic.modelId }, { modelId: "anthropic-retired-model" }]
    expect(catalogOrphanModelIds("anthropic", models, MODEL_DEFINITIONS)).toEqual(["anthropic-retired-model"])
  })

  it("the cloud removes every model id the catalog does not define, from every provider, as dev", () => {
    const discovered = [{ modelId: "openai-compatible-glm5-3" }]
    expect(catalogOrphanModelIds("openai-compatible", discovered, MODEL_DEFINITIONS, true)).toEqual(["openai-compatible-glm5-3"])
  })
})
