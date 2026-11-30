import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..', '..', '..')

const RUN_FROM_THE_CHECKOUT = [
  'docker/mca-runtime/entrypoint.sh',
  'docker/mca-runtime-bash/entrypoint.sh',
  'scripts/build-mca-runtimes.sh',
]

type Entry = { mode: string; path: string }

function indexModes(): Entry[] | null {
  try {
    const out = execFileSync('git', ['-C', REPO, 'ls-files', '-s', '--', 'docker', 'scripts'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const entries = out
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [meta, path] = line.split('\t')
        return { mode: meta.split(' ')[0], path }
      })
    return entries.length > 0 ? entries : null
  } catch {
    return null
  }
}

function diskModes(): Entry[] | null {
  if (!existsSync(join(REPO, 'docker', 'start.sh'))) return null
  const paths = [
    ...readdirSync(join(REPO, 'docker')).map((name) => `docker/${name}`),
    ...RUN_FROM_THE_CHECKOUT,
  ]
  return paths
    .filter((path) => existsSync(join(REPO, path)) && statSync(join(REPO, path)).isFile())
    .map((path) => ({ path, mode: statSync(join(REPO, path)).mode & 0o111 ? '100755' : '100644' }))
}

const fromIndex = indexModes()
const source = fromIndex ? 'the git index' : 'the files on disk (no git index here)'
const entries = fromIndex ?? diskModes()

describe('docker scripts are committed executable', () => {
  it.skipIf(entries === null)(
    entries === null
      ? 'SKIPPED: neither a git index nor docker/ on disk to read the modes from'
      : `docker/*.sh, the runtime entrypoints and scripts/build-mca-runtimes.sh are mode 100755, read from ${source}`,
    () => {
      const scripts = (entries ?? []).filter(
        (f) => /^docker\/[^/]+\.sh$/.test(f.path) || RUN_FROM_THE_CHECKOUT.includes(f.path),
      )
      expect(scripts.map((f) => f.path)).toContain('docker/start.sh')
      expect(scripts.map((f) => f.path)).toEqual(expect.arrayContaining(RUN_FROM_THE_CHECKOUT))
      expect(scripts.filter((f) => f.mode !== '100755').map((f) => f.path)).toEqual([])
    },
  )
})
