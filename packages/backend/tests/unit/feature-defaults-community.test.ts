import { describe, expect, it } from "bun:test"
import { FeatureFlagService } from "../../src/services/feature-flag-service"

const KEYS = ["automate_v1", "tools.user-forms"]

function dbStoringBothOff() {
  const flags = KEYS.map((key) => ({ key, type: "boolean", description: key, category: "x", defaultValue: false }))
  return {
    collection: (name: string) => {
      const docs = name === "feature_flags" ? flags : []
      return {
        findOne: async (query: any) => docs.find((d) => d.key === query.key) ?? null,
        find: () => ({ toArray: async () => docs, sort: () => ({ toArray: async () => docs }) }),
      }
    },
  } as any
}

describe("features that ship turned on, on a community install", () => {
  it("[FDEF-AC-3] Automate and inline user forms resolve on although the database stores them off", async () => {
    const community = new FeatureFlagService(dbStoringBothOff(), () => false)
    const all = await community.resolveAll({ userId: "usr_1", workspaceId: "wks_1" })
    for (const key of KEYS) {
      expect({ key, value: await community.resolve(key, {}) }).toEqual({ key, value: true })
      expect({ key, value: all[key] }).toEqual({ key, value: true })
    }
  })
})
