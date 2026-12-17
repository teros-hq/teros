import { describe, expect, it } from "bun:test"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, resolve } from "node:path"

const MCAS_DIR = resolve(__dirname, "../../../../mcas")
const READS_WORKSPACE_PATH = /requireWorkspacePath|MCA_WORKSPACE_PATH/

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : sourceFiles(full)
    return /\.(ts|js|mjs)$/.test(name) ? [full] : []
  })
}

function containerMcasReadingWorkspacePath(): Array<{ id: string; workspaceMount: boolean }> {
  return readdirSync(MCAS_DIR)
    .filter((id) => existsSync(join(MCAS_DIR, id, "manifest.json")))
    .map((id) => ({ id, manifest: JSON.parse(readFileSync(join(MCAS_DIR, id, "manifest.json"), "utf-8")) }))
    .filter(({ manifest }) => manifest.runtime?.transport === "http")
    .filter(({ id }) =>
      sourceFiles(join(MCAS_DIR, id, "src")).some((file) => READS_WORKSPACE_PATH.test(readFileSync(file, "utf-8"))),
    )
    .map(({ id, manifest }) => ({ id, workspaceMount: manifest.runtime?.workspaceMount === true }))
}

describe("[WPATH-AC-3] container MCAs that read the workspace path mount it", () => {
  it("finds the container MCAs that read the workspace path", () => {
    const ids = containerMcasReadingWorkspacePath().map(({ id }) => id)
    expect(ids).toContain("mca.teros.browser")
    expect(ids).toContain("mca.teros.bash")
  })

  it("every one of them declares runtime.workspaceMount", () => {
    const missing = containerMcasReadingWorkspacePath()
      .filter(({ workspaceMount }) => !workspaceMount)
      .map(({ id }) => id)
    expect(missing).toEqual([])
  })
})
