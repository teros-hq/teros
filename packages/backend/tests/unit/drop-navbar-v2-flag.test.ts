/**
 * FFUI-AC-1 — the navbar_v2 migration deletes that key and leaves every other key.
 *
 * @spec FFUI-REQ-1
 */
import { describe, expect, it } from "bun:test"
import migration from "../../src/migrations/20261207_005_drop_navbar_v2_flag"

type Doc = { key: string }

function dbWith(seed: Record<string, Doc[]>) {
  const cols = new Map<string, Doc[]>(Object.entries(seed).map(([name, docs]) => [name, docs.map((d) => ({ ...d }))]))
  return {
    cols,
    collection(name: string) {
      const docs = cols.get(name) ?? []
      if (!cols.has(name)) cols.set(name, docs)
      return {
        async deleteMany(filter: { key: string }) {
          const before = docs.length
          const kept = docs.filter((d) => d.key !== filter.key)
          docs.splice(0, docs.length, ...kept)
          return { deletedCount: before - kept.length }
        },
      }
    },
  }
}

describe("navbar_v2 flag migration", () => {
  it("[FFUI-AC-1] deletes the flag, its overrides, and its audit rows, and a second run deletes nothing", async () => {
    const db = dbWith({
      feature_flags: [{ key: "navbar_v2" }, { key: "tools.teros-guard" }],
      feature_flag_overrides: [
        { key: "navbar_v2" },
        { key: "navbar_v2" },
        { key: "flows.enabled" },
      ],
      feature_flag_audit_log: [{ key: "navbar_v2" }, { key: "academy.enabled" }],
    })

    await migration.up(db as never)
    expect(db.cols.get("feature_flags")?.map((d) => d.key)).toEqual(["tools.teros-guard"])
    expect(db.cols.get("feature_flag_overrides")?.map((d) => d.key)).toEqual(["flows.enabled"])
    expect(db.cols.get("feature_flag_audit_log")?.map((d) => d.key)).toEqual(["academy.enabled"])

    await migration.up(db as never)
    expect(db.cols.get("feature_flags")?.map((d) => d.key)).toEqual(["tools.teros-guard"])
    expect(db.cols.get("feature_flag_overrides")?.map((d) => d.key)).toEqual(["flows.enabled"])
    expect(db.cols.get("feature_flag_audit_log")?.map((d) => d.key)).toEqual(["academy.enabled"])
  })
})
