/**
 * Containers start an MCA with `tsx src/index.ts`. tsx transforms TypeScript
 * with esbuild, then loads local imports. A parse error exits before listen,
 * and the health probe times out. This bundles each entry with that
 * transformer and does not execute it.
 *
 * @spec MCAENT-REQ-1
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { buildSync, transformSync } from 'esbuild'

const ROOT = join(import.meta.dir, '../../../..')

function entryPoints(): string[] {
  const found: string[] = []
  for (const name of readdirSync(join(ROOT, 'mcas'))) {
    if (!name.startsWith('mca.')) continue
    const file = join(ROOT, 'mcas', name, 'src', 'index.ts')
    try {
      if (statSync(file).isFile()) found.push(file)
    } catch {
      // An MCA without src/index.ts is not this loader's entry.
    }
  }
  return found.sort()
}

/**
 * Transform one entry and the local modules it imports. Packages stay
 * external, so the module is not executed.
 *
 * @spec MCAENT-REQ-1
 */
function transformEntry(file: string): void {
  buildSync({
    entryPoints: [file],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    logLevel: 'silent',
  })
}

describe('MCA entry transform', () => {
  it('[MCAENT-AC-1] every MCA entry transforms, including bash, filesystem, and terminal', () => {
    const entries = entryPoints()
    expect(entries.length).toBeGreaterThan(50)
    const rel = entries.map((file) => file.slice(ROOT.length + 1))
    expect(rel).toContain('mcas/mca.teros.bash/src/index.ts')
    expect(rel).toContain('mcas/mca.teros.filesystem/src/index.ts')
    expect(rel).toContain('mcas/mca.teros.terminal/src/index.ts')

    const failures: string[] = []
    for (const file of entries) {
      try {
        transformEntry(file)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        failures.push(`${file.slice(ROOT.length + 1)}\n${message.split('\n').slice(0, 6).join('\n')}`)
      }
    }
    expect(failures).toEqual([])
  })

  it('[MCAENT-AC-1] two string literals that lost the plus do not transform', () => {
    // The break was inside an object property. At statement level, esbuild
    // inserts a semicolon and the second literal is a separate statement.
    const broken = [
      'server.tool("terminal-create", {',
      '  description:',
      '    "drive it to the link and "',
      '    "hand that step over",',
      '})',
      '',
    ].join('\n')
    expect(() =>
      transformSync(broken, { sourcefile: 'mcas/mca.teros.terminal/src/index.ts', loader: 'ts', format: 'esm' }),
    ).toThrow(/Expected "}"/)
  })
})
