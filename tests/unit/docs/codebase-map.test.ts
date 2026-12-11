/**
 * CODEBASE.md, the map of the code (DEVM-REQ-24, DEVM-REQ-26).
 */
import { describe, expect, it } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { checkCodebaseMap, mapPaths } from "./codebase-map-check"

const ROOT = resolve(import.meta.dir, "../../..")
const MAP = readFileSync(join(ROOT, "CODEBASE.md"), "utf8")

/** A tiny tree with a map that names everything it holds. */
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "codebase-map-"))
  for (const dir of [
    "packages/backend/src/handlers",
    "packages/backend/src/services",
    "packages/app/src/windows",
  ]) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  writeFileSync(join(root, "packages/backend/src/services/health.ts"), "")
  writeFileSync(
    join(root, "CODEBASE.md"),
    [
      "| `packages/backend/src/handlers` | handlers |",
      "| `packages/backend/src/services` | services, `/health` in `packages/backend/src/services/health.ts` |",
      "| `packages/app/src/windows` | windows |",
    ].join("\n"),
  )
  return root
}

describe("CODEBASE.md", () => {
  it("[DEVM-AC-29] the map of this tree is current: every path exists and every top-level source folder is named", () => {
    expect(checkCodebaseMap(ROOT)).toEqual([])
  })

  it("[DEVM-AC-27] answers where the composer, the interface colors, /health, the Setup rows, an app's tools and the reload live, with paths that exist", () => {
    const paths = mapPaths(MAP)
    const answers: Array<[RegExp, string]> = [
      [/chat composer/i, "packages/app/src/components/InputComposer.tsx"],
      [/colors of the interface/i, "packages/app/src/components/mca/primitives/colors.ts"],
      [/`\/health`/, "packages/backend/src/bootstrap/health.ts"],
      [/Setup row/, "packages/backend/src/services/setup"],
      [/app's tools/i, "mcas/mca.teros.admin.community/tools.json"],
      [/reload/i, "mcas/mca.teros.admin.community"],
    ]
    for (const [question, path] of answers) {
      const row = MAP.split("\n").find((line) => line.startsWith("|") && question.test(line))
      expect(row, `no row answers ${question}`).toBeDefined()
      expect(row).toContain(`\`${path}`)
      expect(paths).toContain(path)
    }
    expect(checkCodebaseMap(ROOT).filter((p) => p.includes("does not exist"))).toEqual([])
  })

  it("[DEVM-AC-29] fails when a file the map names is renamed", () => {
    const root = fixture()
    expect(checkCodebaseMap(root)).toEqual([])
    renameSync(
      join(root, "packages/backend/src/services/health.ts"),
      join(root, "packages/backend/src/services/status.ts"),
    )
    expect(checkCodebaseMap(root)).toEqual([
      "names packages/backend/src/services/health.ts, which does not exist",
    ])
  })

  it("[DEVM-AC-29] fails when a top-level source folder is added and not named", () => {
    const root = fixture()
    mkdirSync(join(root, "packages/backend/src/billing"))
    mkdirSync(join(root, "packages/app/src/widgets"))
    expect(checkCodebaseMap(root)).toEqual([
      "does not name packages/backend/src/billing",
      "does not name packages/app/src/widgets",
    ])
  })

  it("in the private tree, a folder the public export leaves out need not be named and must not be", () => {
    const root = fixture()
    mkdirSync(join(root, "packages/backend/src/eval"))
    writeFileSync(
      join(root, "publish.allowlist"),
      "[include]\npackages\n[exclude]\npackages/backend/src/eval   # private\n",
    )
    expect(checkCodebaseMap(root)).toEqual([])
    cpSync(join(root, "CODEBASE.md"), join(root, "CODEBASE.md.bak"))
    writeFileSync(
      join(root, "CODEBASE.md"),
      `${readFileSync(join(root, "CODEBASE.md"), "utf8")}\n| \`packages/backend/src/eval\` | x |\n`,
    )
    expect(checkCodebaseMap(root)).toEqual([
      "names packages/backend/src/eval, which the public export leaves out",
    ])
  })

  it("treats placeholders, globs and bare file names as examples, not paths", () => {
    expect(
      mapPaths(
        "`mcas/<app id>/` `docker/tests/devmode-*.test.sh` `forms.ts` `docker/compose/dev.yml` `docker/devmode/`",
      ),
    ).toEqual(["docker/compose/dev.yml", "docker/devmode"])
  })
})
