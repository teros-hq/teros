/** registry-sync for mca.atlassian.bitbucket: tools.json (what the LLM reads) must match the registered tools exactly. */

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../..")
const indexSource = readFileSync(`${ROOT}/src/index.ts`, "utf8")
const toolsJson = JSON.parse(readFileSync(`${ROOT}/tools.json`, "utf8"))

const registered = [...indexSource.matchAll(/server\.tool\('([^']+)',\s*([A-Za-z0-9_]+)\)/g)].map((m) => ({ name: m[1], symbol: m[2] }))
const jsonByName = new Map<string, any>(toolsJson.tools.map((t: any) => [t.name, t]))
const mod = await import("../../src/tools")

describe("registry-sync — tools.json ↔ src", () => {
  it("registers 31 tools (30 API tools + health check)", () => {
    expect(registered.length).toBe(31)
  })

  it("names 1:1 between server.tool() and tools.json", () => {
    const src = registered.map((r) => r.name).sort()
    expect(src).toEqual(toolsJson.tools.map((t: any) => t.name).sort())
  })

  it.each(registered.map((r) => [r.name, r.symbol] as const))("%s: description and parameters EXACT", (name, symbol) => {
    const config = (mod as any)[symbol]
    expect(config, `${symbol} not exported`).toBeDefined()
    const json = jsonByName.get(name)
    expect(json?.description).toBe(config.description)
    expect(json?.inputSchema).toEqual(config.parameters)
  })
})

describe("policy invariants", () => {
  const tools: any[] = toolsJson.tools

  it("merge-pull, trigger-pipeline, stop-pipeline, create-or-update-file, create-repo are alwaysAsk and say what they do", () => {
    const expectations: Record<string, RegExp> = {
      "merge-pull": /CHANGES THE DESTINATION BRANCH IMMEDIATELY/,
      "trigger-pipeline": /EXECUTES THE REPOSITORY'S bitbucket-pipelines\.yml/,
      "stop-pipeline": /cannot be resumed/,
      "create-or-update-file": /writes a new commit/,
      "create-repo": /Creates a NEW repository/,
    }
    for (const [name, re] of Object.entries(expectations)) {
      const t = tools.find((x) => x.name === name)
      expect(t.annotations.alwaysAsk, name).toBe(true)
      expect(t.description, name).toMatch(re)
    }
  })

  it("read tools are readOnly and never alwaysAsk", () => {
    for (const t of tools.filter((x) => /^(get|list|search|compare)-/.test(x.name))) {
      expect(t.annotations.readOnlyHint, t.name).toBe(true)
      expect(t.annotations.alwaysAsk, t.name).toBeUndefined()
    }
  })

  it("every tool except get-user / get-workspace-context / health takes an optional workspace", () => {
    for (const t of tools) {
      if (["-health-check", "get-user", "get-workspace-context"].includes(t.name)) continue
      expect(t.inputSchema.properties.workspace, t.name).toBeDefined()
      expect(t.inputSchema.required ?? [], t.name).not.toContain("workspace")
    }
  })

  it("no tool exists for things Bitbucket cannot do (declared gaps stay gaps)", () => {
    const names = tools.map((t) => t.name)
    for (const forbidden of [
      "list-issues", "get-issue", "create-issue", "update-issue", "add-issue-comment", "add-labels-to-issue", "search-issues",
      "list-releases", "create-release", "dispatch-event", "get-rate-limit", "rerun-workflow-run", "list-workflows",
      "get-installation-context", "clone-repo", "git-push",
    ]) {
      expect(names, forbidden).not.toContain(forbidden)
    }
  })
})
