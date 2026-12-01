/**
 * TER-609 — animated avatars contract. Animated GIF/WebP support relies
 * on the upload accepting them and the static serve serving them with the right
 * MIME (they are not recompressed, so the animation is preserved). This guard
 * bites if someone removes those formats from the whitelist or the MIME map.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SRC = resolve(__dirname, '../../src')
const read = (rel: string): string => readFileSync(resolve(SRC, rel), 'utf8')

describe('avatar animado (GIF/WebP) · contrato de formatos', () => {
  it('el upload de avatar acepta image/gif e image/webp', () => {
    const src = read('handlers/http-upload-handler.ts')
    const set = src.match(/ALLOWED_AVATAR_MIME_TYPES\s*=\s*new Set\(\[([\s\S]*?)\]\)/)
    expect(set).not.toBeNull()
    expect(set![1]).toContain('image/gif')
    expect(set![1]).toContain('image/webp')
  })

  it('el static serve mapea .gif y .webp a su MIME type', () => {
    // The MIME_TYPES handleStaticFile uses lives in bootstrap/http-server.ts
    // (its own constant, NOT the one in http-upload-handler.ts). Verify the right one:
    // if gif/webp is removed from here, the animated avatar is served as octet-stream.
    const src = read('bootstrap/http-server.ts')
    expect(src).toMatch(/'\.gif':\s*'image\/gif'/)
    expect(src).toMatch(/'\.webp':\s*'image\/webp'/)
  })
})
