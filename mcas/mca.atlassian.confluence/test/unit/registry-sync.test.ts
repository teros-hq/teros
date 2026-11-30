/**
 * registry-sync invariant for mca.atlassian.confluence: the LLM reads tools.json, NOT the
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
  it("registers 49 tools (48 API tools + health check)", () => {
    expect(registered.length).toBe(49)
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

  it("every non-read-only tool is alwaysAsk", () => {
    for (const t of tools) {
      if (t.annotations?.readOnlyHint === true) continue
      expect(t.annotations?.alwaysAsk, `${t.name} must be alwaysAsk`).toBe(true)
    }
  })

  it("every delete-* is irreversible + destructive and says IRREVERSIBLE", () => {
    for (const t of tools.filter((x) => x.name.startsWith("delete-"))) {
      expect(t.annotations.irreversible, t.name).toBe(true)
      expect(t.annotations.destructiveHint, t.name).toBe(true)
      expect(t.description, t.name).toMatch(/IRREVERSIBLE/)
    }
  })

  it("every update-* says plainly that it OVERWRITES and is destructive", () => {
    for (const t of tools.filter((x) => x.name.startsWith("update-"))) {
      expect(t.annotations.destructiveHint, t.name).toBe(true)
      expect(t.description, t.name).toMatch(/OVERWRITES/)
    }
  })

  it("read tools are readOnlyHint and not alwaysAsk", () => {
    for (const t of tools.filter((x) => /^(get|list|search)-/.test(x.name))) {
      expect(t.annotations.readOnlyHint, t.name).toBe(true)
      expect(t.annotations.alwaysAsk, t.name).toBeUndefined()
    }
  })

  it("every tool that uses REST v1 says so in its description (no silent mixing)", () => {
    const v1 = ["search-content", "add-labels", "remove-label", "upload-attachment", "get-current-user", "get-user", "search-users"]
    for (const name of v1) {
      const t = tools.find((x) => x.name === name)
      expect(t.description, name).toMatch(/v1/)
    }
    // and nothing outside that set calls v1
    for (const f of ["spaces", "pages", "blogposts", "comments"]) {
      expect(readFileSync(`${ROOT}/src/tools/${f}.ts`, "utf8"), f).not.toMatch(/api: 'v1'/)
    }
  })

  it("write tools that take a body expose bodyFormat and never offer markdown/wiki", () => {
    for (const name of ["create-page", "update-page", "create-blogpost", "update-blogpost", "create-footer-comment", "create-inline-comment", "update-footer-comment", "update-inline-comment"]) {
      const t = tools.find((x) => x.name === name)
      expect(t.inputSchema.properties.bodyFormat.enum, name).toEqual(["storage", "atlas_doc_format", "plain"])
    }
  })
})
