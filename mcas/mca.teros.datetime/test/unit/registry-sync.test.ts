/**
 * registry-sync invariant of mca.teros.datetime (TER-503, the TER-498 pattern).
 *
 * The LLM reads tools.json, NOT the TS source (criterion 3). This invariant was born
 * BITING: get-current (the most basic tool) was missing from tools.json — the
 * agent could not ask for the current time.
 *
 * v0.9.1: the source of truth is TOOL_REGISTRY (src/tools/index.ts), where
 * each tool is an SDK ToolConfig ({description, parameters, annotations}).
 * The fix in this change adds one more invariant: the 8 tools are PURE
 * functions, so tools.json must declare readOnlyHint: true on all of them —
 * a false seeds 'ask' in the frontend when it should not.
 */

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { TOOL_REGISTRY } from "../../src/tools"

const ROOT = resolve(import.meta.dir, "../..")
const toolsJson = JSON.parse(readFileSync(`${ROOT}/tools.json`, "utf8"))

describe("registry-sync — tools.json ↔ TOOL_REGISTRY", () => {
  it("names 1:1 (get-current incluido — el drift que motivó el primer regen)", () => {
    const srcNames = TOOL_REGISTRY.map((t) => t.name).sort()
    // biome-ignore lint/suspicious/noExplicitAny: shape of tools.json
    const jsonNames = toolsJson.tools.map((t: any) => t.name).sort()
    expect(srcNames).toEqual(jsonNames)
    expect(srcNames).toContain("get-current")
  })

  it.each(TOOL_REGISTRY.map((t) => [t.name] as const))(
    "%s: description e inputSchema EXACTOS",
    (name) => {
      const src = TOOL_REGISTRY.find((t) => t.name === name)
      // biome-ignore lint/suspicious/noExplicitAny: shape of tools.json
      const json = toolsJson.tools.find((t: any) => t.name === name)
      expect(json, `${name} ausente de tools.json`).toBeDefined()
      expect(json.description).toBe(src?.tool.description)
      expect(json.inputSchema).toEqual(src?.tool.parameters)
    },
  )

  // Born from the v0.9.1 fix bug: the 6 pure tools (format, parse,
  // convert-timezone, add, subtract, diff) were marked readOnlyHint:
  // false in tools.json and seeded 'ask' in the frontend when they should not.
  it("las 8 tools (funciones puras) declaran readOnlyHint: true en tools.json", () => {
    for (const t of toolsJson.tools) {
      expect(
        t.annotations?.readOnlyHint,
        `${t.name}: readOnlyHint debe ser true (tool pura, no muta nada)`,
      ).toBe(true)
    }
  })

  it("la fuente declara readOnlyHint: true en las 8 (drift fuente ↔ tools.json)", () => {
    for (const { name, tool } of TOOL_REGISTRY) {
      expect(
        tool.annotations?.readOnlyHint,
        `${name}: la fuente debe declarar readOnlyHint: true`,
      ).toBe(true)
    }
  })
})
