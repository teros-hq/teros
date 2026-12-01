import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { NAMES_WITH_AVATARS, getAvatarForName } from '../data/agentPersonalities'

/**
 * TER-606 — lint-as-test (no render): every name flagged in NAMES_WITH_AVATARS
 * must have its physical asset in the backend's static dir, with the SAME extension
 * that getAvatarForName assumes (.jpg). Otherwise, creating an agent with that name gives
 * 404 → broken avatar. It also bites if a .png/.webp avatar is added to the
 * whitelist without updating getAvatarForName.
 *
 * It lives in src/test/ (not in src/data/) because .gitignore ignores any `data/`.
 */
describe('agent avatars · paridad whitelist ↔ assets', () => {
  // The `test:render` script runs with cwd = packages/app → ../backend/static.
  const staticDir = resolve(process.cwd(), '..', 'backend', 'static')

  it('el static dir del backend es accesible (ancla del test)', () => {
    expect(existsSync(staticDir) && statSync(staticDir).isDirectory()).toBe(true)
  })

  it('la whitelist no está vacía (sanity)', () => {
    expect(NAMES_WITH_AVATARS.length).toBeGreaterThan(0)
  })

  for (const name of NAMES_WITH_AVATARS) {
    it(`${name} tiene su fichero ${getAvatarForName(name)} en backend/static`, () => {
      expect(existsSync(resolve(staticDir, getAvatarForName(name)))).toBe(true)
    })
  }
})
