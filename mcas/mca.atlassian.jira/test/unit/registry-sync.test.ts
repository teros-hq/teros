/**
 * registry-sync invariant for mca.atlassian.jira: the LLM reads tools.json, NOT the
 * TS source, so tools.json must match the registered tools exactly.
 */

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../..")
const indexSource = readFileSync(`${ROOT}/src/index.ts`, "utf8")
const toolsJson = JSON.parse(readFileSync(`${ROOT}/tools.json`, "utf8"))

const registered = [...indexSource.matchAll(/server\.tool\('([^']+)',\s*([A-Za-z0-9_]+)\)/g)].map((m) => ({
  name: m[1],
  symbol: m[2],
}))

const jsonByName = new Map<string, { description: string; inputSchema: unknown }>(
  // biome-ignore lint/suspicious/noExplicitAny: tools.json shape
  toolsJson.tools.map((t: any) => [t.name, t]),
)

const mod = await import("../../src/tools")

describe("registry-sync — tools.json ↔ src", () => {
  it("registers 86 tools (85 API tools + health check)", () => {
    expect(registered.length).toBe(86)
  })

  it("names 1:1 between server.tool() and tools.json", () => {
    const srcNames = [...indexSource.matchAll(/server\.tool\('([^']+)'/g)].map((m) => m[1]).sort()
    // biome-ignore lint/suspicious/noExplicitAny: tools.json shape
    const jsonNames = toolsJson.tools.map((t: any) => t.name).sort()
    expect(srcNames).toEqual(jsonNames)
  })

  it.each(registered.map((r) => [r.name, r.symbol] as const))("%s: description and parameters EXACT", (name, symbol) => {
    // biome-ignore lint/suspicious/noExplicitAny: dynamic module access
    const config = (mod as any)[symbol]
    expect(config, `${symbol} not exported from src/tools`).toBeDefined()
    const json = jsonByName.get(name)
    expect(json, `${name} missing from tools.json`).toBeDefined()
    expect(json?.description).toBe(config.description)
    expect(json?.inputSchema).toEqual(config.parameters)
  })
})

describe("registry-sync — policy invariants", () => {
  // biome-ignore lint/suspicious/noExplicitAny: tools.json shape
  const tools: any[] = toolsJson.tools

  it("every tool accepts the optional `site` argument (multi-site decision)", () => {
    for (const t of tools) {
      if (t.name === "-health-check") continue
      expect(t.inputSchema.properties.site, t.name).toBeDefined()
      expect(t.inputSchema.required ?? [], t.name).not.toContain("site")
    }
  })

  it("every non-read-only tool is alwaysAsk; every delete is irreversible + destructive", () => {
    for (const t of tools) {
      if (t.annotations?.readOnlyHint === true) continue
      expect(t.annotations?.alwaysAsk, `${t.name} must be alwaysAsk`).toBe(true)
    }
    for (const t of tools.filter((x) => x.name.startsWith("delete-") || x.name === "close-sprint")) {
      expect(t.annotations.irreversible, t.name).toBe(true)
      expect(t.annotations.destructiveHint, t.name).toBe(true)
      expect(t.description, t.name).toMatch(/IRREVERSIBLE/)
    }
  })

  it("read tools are readOnlyHint and not alwaysAsk", () => {
    for (const t of tools.filter((x) => /^(get|list|search|count|validate|find|bulk-fetch|bulk-get|check)-/.test(x.name))) {
      expect(t.annotations.readOnlyHint, t.name).toBe(true)
      expect(t.annotations.alwaysAsk, t.name).toBeUndefined()
    }
  })
})
