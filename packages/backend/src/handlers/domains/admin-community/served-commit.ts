/**
 * Which commit this backend serves.
 *
 * - Developer Mode: the whole source copy is mounted at the image's `/app`, so the
 *   commit is the copy's git `HEAD`. The image has no git binary: `.git` is read
 *   as files (HEAD, loose refs, packed-refs).
 * - Otherwise: the commit the image was built from, baked as `TEROS_REVISION`.
 */
import { existsSync, readFileSync, statSync } from "node:fs"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const SHA = /^[0-9a-f]{40}$/
const here = dirname(fileURLToPath(import.meta.url))

function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim()
  } catch {
    return null
  }
}

/** The git directory of `root` (`.git` as a folder, or the folder a `.git` file points at). */
function gitDirOf(root: string): string | null {
  const dotGit = join(root, ".git")
  if (!existsSync(dotGit)) return null
  if (statSync(dotGit).isDirectory()) return dotGit
  const pointer = read(dotGit)?.match(/^gitdir:\s*(.+)$/)?.[1]
  if (!pointer) return null
  return isAbsolute(pointer) ? pointer : resolve(root, pointer)
}

function resolveRef(gitDir: string, ref: string): string | null {
  // A linked worktree keeps its branches in the main repository (`commondir`).
  const common = read(join(gitDir, "commondir"))
  const dirs = common ? [gitDir, resolve(gitDir, common)] : [gitDir]
  for (const dir of dirs) {
    const loose = read(join(dir, ref))
    if (loose && SHA.test(loose)) return loose
    const packed = read(join(dir, "packed-refs"))
    const line = packed?.split("\n").find((l) => l.endsWith(` ${ref}`))
    const sha = line?.split(" ")[0]
    if (sha && SHA.test(sha)) return sha
  }
  return null
}

/**
 * The commit `HEAD` names in the git checkout at `root`, without a git binary.
 * @spec CADM-REQ-4
 */
export function gitHeadCommit(root: string): string | null {
  const gitDir = gitDirOf(root)
  if (!gitDir) return null
  const head = read(join(gitDir, "HEAD"))
  if (!head) return null
  if (SHA.test(head)) return head
  const ref = head.match(/^ref:\s*(\S+)$/)?.[1]
  return ref ? resolveRef(gitDir, ref) : null
}

/** The nearest folder above `from` that holds a `.git`. */
export function findRepoRoot(from: string = here): string | null {
  let dir = resolve(from)
  for (let depth = 0; depth < 10; depth++) {
    if (existsSync(join(dir, ".git"))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

/**
 * The commit this backend serves: the source copy's `HEAD` in Developer Mode, else the
 * image's `TEROS_REVISION`; null when neither is known.
 * @spec CADM-REQ-4
 */
export function servedCommit(
  devmode: boolean,
  env: NodeJS.ProcessEnv = process.env,
  repoRoot: string | null = findRepoRoot(),
): string | null {
  if (devmode) return repoRoot ? gitHeadCommit(repoRoot) : null
  const revision = env.TEROS_REVISION?.trim()
  return revision && SHA.test(revision) ? revision : null
}
