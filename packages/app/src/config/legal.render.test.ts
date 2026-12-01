/**
 * LGL-AC-1 — the app names its license truthfully (docs/specs/20261130_license-in-the-app.md).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LICENSE_URL, NOTICE_URL, SOURCE_REPOSITORY_URL, TEROS_ATTRIBUTION } from './legal'

const APP = join(__dirname, '../..')
const LOCALES = join(APP, 'src/i18n/locales')
const GENERATED = ['src/editor-bundle/', 'src/windows/CodeEditorWindow/editorBundle.ts']
const FORBIDDEN = /\bFSL\b|functional source|fair source/i

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (name === 'node_modules' || name.startsWith('.')) return []
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(tsx?|json)$/.test(name) ? [path] : []
  })
}

describe('license copy (LGL-REQ-1)', () => {
  it('[LGL-AC-1] the self-hosted welcome note names the GNU AGPL v3 in every locale', () => {
    const expected: Record<string, string> = {
      'en-US': 'Open source under the GNU AGPL v3',
      'es-ES': 'Open source bajo la licencia GNU AGPL v3',
      'ko-KR': 'GNU AGPL v3 라이선스의 오픈 소스',
    }
    for (const [locale, text] of Object.entries(expected)) {
      const json = JSON.parse(readFileSync(join(LOCALES, `${locale}.json`), 'utf8'))
      expect(json.auth.selfHostedNotice2).toBe(text)
    }
  })

  it('[LGL-AC-1] no app code or translation mentions FSL, Functional Source License or fair source', () => {
    const offenders = [...sourceFiles(join(APP, 'src')), ...sourceFiles(join(APP, 'app'))]
      .map((path) => relative(APP, path))
      .filter((path) => !GENERATED.some((g) => path.startsWith(g)))
      .filter((path) => !path.endsWith('legal.render.test.ts'))
      .filter((path) => FORBIDDEN.test(readFileSync(join(APP, path), 'utf8')))
    expect(offenders).toEqual([])
  })

  it('[LGL-AC-1] the license links point to the public repository', () => {
    expect(LICENSE_URL).toBe(`${SOURCE_REPOSITORY_URL}/blob/main/LICENSE.md`)
    expect(NOTICE_URL).toBe(`${SOURCE_REPOSITORY_URL}/blob/main/NOTICE.md`)
    expect(TEROS_ATTRIBUTION).toBe('Based on Teros by Teros AI, S.L. — https://teros.ai')
  })
})
