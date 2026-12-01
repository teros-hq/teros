import { describe, expect, it } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  gitHeadCommit,
  servedCommit,
} from "../../src/handlers/domains/admin-community/served-commit"

const A = "a".repeat(40)
const B = "b".repeat(40)

function fakeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "served-commit-"))
  for (const [path, body] of Object.entries(files)) {
    const full = join(root, ".git", path)
    mkdirSync(join(full, ".."), { recursive: true })
    writeFileSync(full, body)
  }
  return root
}

describe("served commit", () => {
  it("reads a branch HEAD from a loose ref", () => {
    const root = fakeRepo({ HEAD: "ref: refs/heads/main\n", "refs/heads/main": `${A}\n` })
    expect(gitHeadCommit(root)).toBe(A)
  })

  it("reads a branch HEAD from packed-refs and a detached HEAD", () => {
    const packed = fakeRepo({
      HEAD: "ref: refs/heads/dev\n",
      "packed-refs": `# pack-refs with: peeled\n${B} refs/heads/dev\n`,
    })
    expect(gitHeadCommit(packed)).toBe(B)
    expect(gitHeadCommit(fakeRepo({ HEAD: `${A}\n` }))).toBe(A)
  })

  it("agrees with git on a real repository", () => {
    const root = mkdtempSync(join(tmpdir(), "served-commit-git-"))
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args])
        .toString()
        .trim()
    git("init", "-q", "-b", "main")
    writeFileSync(join(root, "f"), "x")
    git("add", "f")
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c")
    git("pack-refs", "--all")
    expect(gitHeadCommit(root)).toBe(git("rev-parse", "HEAD"))
  })

  it("[CADM-AC-4] is the source copy's HEAD in Developer Mode and the image revision otherwise", () => {
    const root = fakeRepo({ HEAD: `${A}\n` })
    expect(servedCommit(true, { TEROS_REVISION: B }, root)).toBe(A)
    expect(servedCommit(false, { TEROS_REVISION: B }, root)).toBe(B)
    expect(servedCommit(false, { TEROS_REVISION: "" }, root)).toBeNull()
    expect(servedCommit(true, {}, null)).toBeNull()
  })
})
