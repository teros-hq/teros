import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { storeRegistry } from '../StoreRegistry'

const STORE_DIR = join(__dirname, '../..')
const storeFiles = readdirSync(STORE_DIR).filter((file) => file.endsWith('Store.ts'))
const storeName = (file: string) => file.replace(/Store\.ts$/, '')

const WINDOW_RUNTIME_STORES = ['voiceSpeaking', 'windowChrome', 'windowTabMeta']

beforeAll(async () => {
  await Promise.all(storeFiles.map((file) => import(join(STORE_DIR, file))))
})

describe('Store registration completeness', () => {
  it('finds the store modules', () => {
    expect(storeFiles.length).toBeGreaterThan(WINDOW_RUNTIME_STORES.length)
  })

  it('every store that holds account data is registered, so logout resets it', () => {
    const registered = storeRegistry.getRegisteredStores()
    const unregistered = storeFiles
      .map(storeName)
      .filter((name) => !WINDOW_RUNTIME_STORES.includes(name) && !registered.includes(name))
    expect(unregistered).toEqual([])
  })
})
