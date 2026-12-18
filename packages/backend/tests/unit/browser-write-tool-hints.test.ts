import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const BROWSER_DIR = resolve(__dirname, "../../../../mcas/mca.teros.browser")

function curatedAnnotations(tool: string): unknown {
  const tools = JSON.parse(readFileSync(resolve(BROWSER_DIR, "tools.json"), "utf8")).tools as Array<{
    name: string
    annotations?: unknown
  }>
  return tools.find((entry) => entry.name === tool)?.annotations
}

function sourceAnnotations(tool: string): string | undefined {
  const source = readFileSync(resolve(BROWSER_DIR, "src/index.ts"), "utf8")
  const match = new RegExp(`server\\.tool\\('${tool}', \\{\\s*annotations: (\\{[^}]*\\})`).exec(source)
  return match?.[1]
}

describe("[WPATH-AC-7] browser tools that write the workspace are not read-only", () => {
  for (const tool of ["browser-take-screenshot", "browser-snapshot", "browser-start-recording", "browser-stop-recording"]) {
    it(`${tool} is safeWrite in tools.json and in the source`, () => {
      expect(curatedAnnotations(tool)).toEqual({ readOnlyHint: false, safeWriteHint: true })
      expect(sourceAnnotations(tool)).toBe("{ readOnlyHint: false, safeWriteHint: true }")
    })
  }

  it("the browser manifest hides other apps' state under /workspace/.apps", () => {
    const manifest = JSON.parse(readFileSync(resolve(BROWSER_DIR, "manifest.json"), "utf8"))
    expect(manifest.runtime.workspaceMount).toBe(true)
    expect(manifest.runtime.workspaceHideAppData).toBe(true)
  })
})
