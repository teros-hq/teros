import { describe, expect, it } from "bun:test"
import { getRegistryDefault } from "./feature-flags"

describe("features that ship turned on", () => {
  it("[FDEF-AC-1] Automate is on by default", () => {
    expect(getRegistryDefault("automate_v1")).toBe(true)
  })

  it("[FDEF-AC-2] inline user forms are on by default", () => {
    expect(getRegistryDefault("tools.user-forms")).toBe(true)
  })
})
