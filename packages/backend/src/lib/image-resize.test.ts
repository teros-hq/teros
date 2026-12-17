import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { resizeImage } from './image-resize'

const OPTIONS = { width: 8, height: 8, fit: 'cover', format: 'png', quality: 80 } as const

let dir: string
let cache: string
let file: string

const paint = (background: string) =>
  sharp({ create: { width: 32, height: 32, channels: 3, background } }).png().toFile(file)

/** Resize, and wait until the copy (written in the background) is on disk. */
async function resize() {
  const result = await resizeImage(file, OPTIONS, cache)
  await Bun.sleep(50)
  const { data } = await sharp(result.data).raw().toBuffer({ resolveWithObject: true })
  return { cached: result.cached, rgb: [...data.subarray(0, 3)] }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'image-resize-'))
  cache = join(dir, 'cache')
  file = join(dir, 'avatar.png')
  await paint('#ff0000')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('resized image cache', () => {
  it('serves the copy while the image is the same', async () => {
    expect(await resize()).toEqual({ cached: false, rgb: [255, 0, 0] })
    expect(await resize()).toEqual({ cached: true, rgb: [255, 0, 0] })
  })

  it('serves the new image as soon as the file is replaced', async () => {
    await resize()
    await paint('#0000ff')
    expect(await resize()).toEqual({ cached: false, rgb: [0, 0, 255] })
  })

  it('makes the copy again after a day', async () => {
    await resize()
    const [copy] = await readdir(cache)
    const old = new Date(Date.now() - 25 * 3600 * 1000)
    await utimes(join(cache, copy), old, old)
    expect((await resize()).cached).toBe(false)
    expect((await resize()).cached).toBe(true)
  })
})
