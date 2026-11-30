import { describe, expect, it } from "bun:test"
import { CLOUD_FEATURE_FLAGS, CLOUD_FLAG_DESCRIPTIONS } from "./feature-flags-cloud"
import { FEATURE_FLAG_KEYS, FEATURE_FLAG_REGISTRY } from "./feature-flags"

const cloudKeys = new Set(CLOUD_FEATURE_FLAGS.flatMap((g) => Object.keys(g.flags)))

describe("feature flag registry and the cloud flags", () => {
  it("every flag outside the cloud set reads as a public install: no Latitude, beta, waitlist or Spanish", () => {
    for (const key of FEATURE_FLAG_KEYS) {
      if (cloudKeys.has(key) || key in CLOUD_FLAG_DESCRIPTIONS) continue
      const d = FEATURE_FLAG_REGISTRY[key].description
      expect({ key, hit: /latitude|private beta|waitlist|teros-glm|\bFase\b|presencia|[áéíóúñ¿¡]/i.test(d) }).toEqual({ key, hit: false })
    }
  })

  it("each cloud flag sits right after the flag it follows", () => {
    for (const group of CLOUD_FEATURE_FLAGS) {
      const at = FEATURE_FLAG_KEYS.indexOf(group.after)
      expect(at).toBeGreaterThanOrEqual(0)
      expect(FEATURE_FLAG_KEYS.slice(at + 1, at + 1 + Object.keys(group.flags).length)).toEqual(Object.keys(group.flags))
    }
  })

  it("a cloud description replaces only the text of a flag that exists", () => {
    for (const [key, description] of Object.entries(CLOUD_FLAG_DESCRIPTIONS)) {
      expect(FEATURE_FLAG_REGISTRY[key]?.description).toBe(description)
    }
  })

  it("every flag key is unique and matches its definition", () => {
    expect(new Set(FEATURE_FLAG_KEYS).size).toBe(FEATURE_FLAG_KEYS.length)
    for (const key of FEATURE_FLAG_KEYS) expect(FEATURE_FLAG_REGISTRY[key].key).toBe(key)
  })
})
