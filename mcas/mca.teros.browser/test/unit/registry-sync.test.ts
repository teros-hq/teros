import { describe, expect, it } from "bun:test"
import type { McaServer } from "@teros/mca-sdk"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { registerVisibleTools } from "../../src/visible/tools"

const ROOT = resolve(import.meta.dir, "../..")
const indexSource = readFileSync(`${ROOT}/src/index.ts`, "utf8")
const toolsJson = JSON.parse(readFileSync(`${ROOT}/tools.json`, "utf8"))

const inlineNames = [...indexSource.matchAll(/server\.tool\('([^']+)'/g)].map((m) => m[1])

type ToolDef = { description: string; parameters: unknown }
const visibleTools = new Map<string, ToolDef>()
const recordingServer = { tool: (name: string, config: ToolDef) => visibleTools.set(name, config) }
registerVisibleTools(recordingServer as unknown as McaServer, () => null)

const srcNames = [...inlineNames, ...visibleTools.keys()]

const srcDescriptions = new Map(
  [...indexSource.matchAll(
    /server\.tool\('([^']+)',\s*\{\s*(?:\/\/[^\n]*\s*)*(?:annotations:\s*\{[^}]*\},\s*(?:\/\/[^\n]*\s*)*)?description:\s*('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g,
  )].map((m) => [m[1], m[2].slice(1, -1)]),
)

describe("registry-sync — tools.json ↔ src (index.ts inline + visible/tools.ts)", () => {
  it("names 1:1", () => {
    // biome-ignore lint/suspicious/noExplicitAny: shape del tools.json
    const jsonNames = toolsJson.tools.map((t: any) => t.name).sort()
    expect([...srcNames].sort()).toEqual(jsonNames)
  })

  it("la regex de bloques inline captura la description de cada server.tool() (anti-NO-OP)", () => {
    expect([...srcDescriptions.keys()]).toEqual(inlineNames)
  })

  it.each(inlineNames.map((n) => [n] as const))("%s: description EXACTA", (name) => {
    // biome-ignore lint/suspicious/noExplicitAny: shape del tools.json
    const json = toolsJson.tools.find((t: any) => t.name === name)
    expect(json, `${name} ausente de tools.json`).toBeDefined()
    expect(json.description).toBe(srcDescriptions.get(name))
  })

  it.each([...visibleTools.keys()].map((n) => [n] as const))("%s: description e inputSchema EXACTOS", (name) => {
    // biome-ignore lint/suspicious/noExplicitAny: shape del tools.json
    const json = toolsJson.tools.find((t: any) => t.name === name)
    expect(json, `${name} ausente de tools.json`).toBeDefined()
    expect(json.description).toBe(visibleTools.get(name)?.description)
    expect(json.inputSchema).toEqual(visibleTools.get(name)?.parameters)
  })
})
