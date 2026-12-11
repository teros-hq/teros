import { describe, expect, it } from "bun:test"
import { getRegistryDefault } from "./feature-flags"

describe("features that ship turned on", () => {
  it("[FDEF-AC-1] Automate is on by default", () => {
    expect(getRegistryDefault("automate_v1")).toBe(true)
  })

})
