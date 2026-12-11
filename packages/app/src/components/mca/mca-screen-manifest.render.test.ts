import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  discoverScreens,
  manifestIsCurrent,
  manifestPath,
  renderManifest,
} from '../../../scripts/generate-mca-screen-manifest.mjs'

describe('MCA screen manifest', () => {
  it('[MCASCR-AC-1] the committed manifest matches the screen folders and imports only their register modules', () => {
    const current = manifestIsCurrent()
    expect(current.ok).toBe(true)
    const screens = discoverScreens()
    expect(screens.map((s) => s.dir)).toContain('board')
    expect(screens.map((s) => s.dir)).toContain('bash')
    const text = readFileSync(manifestPath, 'utf8')
    const screenImports = text.split('\n').filter((l) => l.includes("from './renderers/"))
    expect(screenImports.length).toBe(screens.length)
    for (const line of screenImports) {
      expect(line).toMatch(/from '\.\/renderers\/[a-z0-9-]+\/register'$/)
    }
    expect(text).not.toMatch(/renderers\/index|RendererTemplate|\.test'/)
    const check = spawnSync(process.execPath, ['scripts/generate-mca-screen-manifest.mjs', '--check'], {
      cwd: join(import.meta.dirname, '../../..'),
      encoding: 'utf8',
    })
    expect(check.status).toBe(0)
  })

  it('[MCASCR-AC-2] a folder without register.ts is not a screen, and a stale manifest does not match', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mca-screens-'))
    mkdirSync(join(dir, 'kept'))
    writeFileSync(join(dir, 'kept', 'register.ts'), 'export const mcaScreen = {}\n')
    mkdirSync(join(dir, 'notes'))
    writeFileSync(join(dir, 'notes', 'helper.ts'), 'export const extra = 1\n')
    writeFileSync(join(dir, 'index.ts'), "export * from './kept/register'\n")
    expect(discoverScreens(dir).map((s) => s.dir)).toEqual(['kept'])

    const dropped = discoverScreens().filter((s) => s.dir !== 'bash')
    expect(renderManifest(dropped)).not.toBe(readFileSync(manifestPath, 'utf8'))
  })

  it('[MCASCR-AC-3] ensureMcasRegistered still calls the generated registration once', () => {
    const src = readFileSync(join(import.meta.dirname, 'registerMcas.ts'), 'utf8')
    expect(src).toMatch(/export function ensureMcasRegistered/)
    expect(src).toMatch(/export function registerAllMcas/)
    expect(src).toMatch(/registerGeneratedMcaScreens\(\)/)
    expect(src).not.toMatch(/McaRegistry\.register\(/)
    expect(src).toMatch(/if \(!registered\)/)
  })
})
