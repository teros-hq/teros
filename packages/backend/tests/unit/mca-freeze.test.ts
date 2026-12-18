/**
 * MCA freeze: the MCAs under mcas/ are a subset of the committed list of
 * 2026-12-12, which only shrinks. A new integration is an Agent App.
 * One exception, 2026-12-16: `mca.teros.requests`, the app with which every
 * agent asks the person (PREQ-REQ-1).
 */

import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const MCAS = resolve(__dirname, "../../../../mcas")
const FROZEN: string[] = JSON.parse(readFileSync(join(__dirname, "fixtures/mca-ids-frozen.json"), "utf8"))
const FROZEN_AT_MOST = 95

function mcaIds(): string[] {
  const ids: string[] = []
  for (const entry of readdirSync(MCAS, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    ids.push(entry.name)
    const manifest = join(MCAS, entry.name, "manifest.json")
    if (existsSync(manifest)) {
      const id = JSON.parse(readFileSync(manifest, "utf8")).id
      if (typeof id === "string") ids.push(id)
    }
  }
  return [...new Set(ids)].sort()
}

describe("MCA freeze", () => {
  it("every MCA id under mcas/ is in the frozen list", () => {
    expect(mcaIds().filter((id) => !FROZEN.includes(id))).toEqual([])
  })

  it("the frozen list only shrinks", () => {
    expect(FROZEN.length).toBeLessThanOrEqual(FROZEN_AT_MOST)
    expect(new Set(FROZEN).size).toBe(FROZEN.length)
  })
})
