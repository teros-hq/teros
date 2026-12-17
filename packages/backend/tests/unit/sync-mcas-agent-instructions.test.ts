/**
 * The catalog sync and an app's own rules (docs/specs/apps/manifest-instructions.md).
 * Against a real MongoDB (MONGODB_URI, throwaway db), with the manifests of the repo.
 */

import { afterAll, beforeAll, expect, it } from 'bun:test'
import { readFileSync } from 'fs'
import { join } from 'path'
import { validateMCAManifest } from '@teros/shared'
import { type Db, MongoClient } from 'mongodb'
import { syncMcas } from '../../src/scripts/sync-mcas'

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017'

let client: MongoClient
let db: Db

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 })
  await client.connect()
  db = client.db(`teros_sync_rules_test_${Date.now()}`)
})

afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

const manifest = (id: string) =>
  JSON.parse(readFileSync(join(import.meta.dir, `../../../../mcas/${id}/manifest.json`), 'utf8'))

it('[MINS-AC-1] the sync stores the rules of a manifest, and removes the ones a manifest does not have', async () => {
  const catalog = db.collection('mca_catalog')
  const now = new Date().toISOString()
  await catalog.insertMany([
    { mcaId: 'mca.github', createdAt: now },
    { mcaId: 'mca.penpot', agentInstructions: 'dropped from the manifest', createdAt: now },
  ])

  await syncMcas(false, db, { onInvalid: 'collect' })

  const github = await catalog.findOne({ mcaId: 'mca.github' })
  expect(github?.agentInstructions).toBe(manifest('mca.github').agentInstructions)
  const penpot = await catalog.findOne({ mcaId: 'mca.penpot' })
  expect(penpot?.name).toBe('Penpot')
  expect(penpot && 'agentInstructions' in penpot).toBe(false)
}, 120_000)

it('[MINS-AC-1] a manifest with more than 4,000 characters of rules is refused', () => {
  const base = manifest('mca.github')
  expect(validateMCAManifest({ ...base, agentInstructions: 'x'.repeat(4000) }).valid).toBe(true)
  expect(validateMCAManifest({ ...base, agentInstructions: 'x'.repeat(4001) }).valid).toBe(false)
})
