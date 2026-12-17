/**
 * Checks CODEBASE.md, the map of the code, against the tree (DEVM-REQ-26).
 *
 *   - every repository path the map names in backticks exists;
 *   - every top-level folder of `packages/backend/src` and `packages/app/src` is named;
 *   - when `publish.allowlist` is present (the private tree), the map names nothing the
 *     public export leaves out, and folders it leaves out need not be named.
 *
 * A span counts as a repository path when it starts with one of the repository's
 * top-level folders or is a compose file; spans with a placeholder (`<…>`) or a glob are
 * examples, not paths. `data/` is created by an install at run time, so it is not in git.
 *
 * @spec DEVM-REQ-26
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOTS = ["packages/", "mcas/", "docker/", "tests/", ".secrets/"]
const COMPOSE = /^docker-compose[\w.-]*\.ya?ml$/
/** Folders the map must cover, top-level folder by top-level folder. */
export const COVERED_SOURCES = ["packages/backend/src", "packages/app/src"]
/** Folders the public export fills with edition stand-ins from `scripts/publish/overlay`. */
const EDITION_STAND_INS = ["packages/app/src/cloud"]

/** Repository paths named in backticks, without a trailing slash. */
export function mapPaths(markdown: string): string[] {
  const found = new Set<string>()
  for (const match of markdown.matchAll(/`([^`\n]+)`/g)) {
    const span = match[1].trim()
    if (/[\s<>*{}]/.test(span)) continue
    if (!ROOTS.some((r) => span.startsWith(r)) && !COMPOSE.test(span)) continue
    found.add(span.replace(/\/+$/, ""))
  }
  return [...found]
}

/** Prefixes the public export removes, read from the `[exclude]` section. */
export function excludedPrefixes(allowlist: string): string[] {
  const prefixes: string[] = []
  let section = ""
  for (const raw of allowlist.split("\n")) {
    const line = raw.replace(/#.*/, "").trim()
    if (!line) continue
    if (line === "[include]" || line === "[exclude]") {
      section = line
      continue
    }
    if (section !== "[exclude]" || line.startsWith("!") || /[*?[]/.test(line)) continue
    prefixes.push(line.replace(/\/+$/, ""))
  }
  return prefixes
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`)

function pathProblems(root: string, paths: string[], excluded: string[]): string[] {
  const problems: string[] = []
  for (const path of paths) {
    if (!existsSync(join(root, path))) problems.push(`names ${path}, which does not exist`)
    if (excluded.some((prefix) => under(path, prefix))) {
      problems.push(`names ${path}, which the public export leaves out`)
    }
  }
  return problems
}

function coverageProblems(root: string, paths: string[], excluded: string[]): string[] {
  const problems: string[] = []
  for (const source of COVERED_SOURCES) {
    const dir = join(root, source)
    if (!existsSync(dir)) continue
    const folders = readdirSync(dir)
      .filter((entry) => statSync(join(dir, entry)).isDirectory())
      .map((entry) => `${source}/${entry}`)
      .filter((folder) => !excluded.some((prefix) => under(folder, prefix)))
      .filter((folder) => !EDITION_STAND_INS.includes(folder))
    for (const folder of folders) {
      if (!paths.some((path) => under(path, folder))) problems.push(`does not name ${folder}`)
    }
  }
  return problems
}

/** Everything wrong with the map; empty when it is current. */
export function checkCodebaseMap(root: string): string[] {
  const mapFile = join(root, "CODEBASE.md")
  if (!existsSync(mapFile)) return ["CODEBASE.md does not exist"]
  const paths = mapPaths(readFileSync(mapFile, "utf8"))
  const allowlistFile = join(root, "publish.allowlist")
  const excluded = existsSync(allowlistFile)
    ? excludedPrefixes(readFileSync(allowlistFile, "utf8"))
    : []
  return [...pathProblems(root, paths, excluded), ...coverageProblems(root, paths, excluded)]
}
