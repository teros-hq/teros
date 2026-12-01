/**
 * MPR-AC-1 / MPR-AC-2 — the third-party MCA prefix migration over a real Mongo.
 *   MONGODB_URI=mongodb://127.0.0.1:27017 bun test tests/unit/rename-third-party-mcas-migration.test.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import migration, { applyThirdPartyMcaRenames } from '../../src/migrations/20261130_001_rename_third_party_mcas'

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27030'
const dbName = `${process.env.MONGODB_DATABASE ?? 'teros_test_muw'}_mig_mpr`

let client: MongoClient
let db: Db

const sorted = async (name: string, key: string) =>
  JSON.stringify(await db.collection(name).find({}, { projection: { _id: 0 }, sort: { [key]: 1 } }).toArray())

beforeAll(async () => {
  client = new MongoClient(uri)
  await client.connect()
  db = client.db(dbName)
})
afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})
beforeEach(async () => {
  for (const c of ['apps', 'agents', 'mca_catalog', 'mca_tool_health', 'tool_executions', 'workspaces'])
    await db.collection(c).deleteMany({})
  await db.collection('apps').insertMany([
    { appId: 'app_h', mcaId: 'mca.teros.holded', name: 'holded', ownerId: 'ws1' },
    { appId: 'app_g', mcaId: 'mca.teros.granola', name: 'granola', ownerId: 'ws1' },
    { appId: 'app_o', mcaId: 'mca.teros.onepassword', name: 'my-vault', ownerId: 'ws2' },
    { appId: 'app_b', mcaId: 'mca.teros.bash', name: 'bash', ownerId: 'ws1' },
  ])
  await db.collection('agents').insertMany([
    { agentId: 'a1', enabledSystemApps: ['mca.teros.holded', 'mca.teros.ui'], disabledSystemApps: ['mca.teros.granola'] },
    { agentId: 'a2', enabledSystemApps: ['mca.teros.onepassword', 'mca.onepassword'], disabledSystemApps: [] },
  ])
  await db.collection('workspaces').insertMany([
    { workspaceId: 'ws1', settings: { terosGuard: { enabled: true, apps: ['mca.teros.bash', 'mca.teros.holded'] } } },
    { workspaceId: 'ws2', settings: { terosGuard: { enabled: true, apps: ['mca.teros.holded', 'mca.holded'] } } },
    { workspaceId: 'ws3', settings: {} },
  ])
  await db.collection('mca_catalog').insertMany([
    { mcaId: 'mca.teros.holded', name: 'Holded' },
    { mcaId: 'mca.teros.granola', name: 'Granola' },
    { mcaId: 'mca.teros.bash', name: 'Bash' },
  ])
  await db.collection('mca_tool_health').insertOne({ mcaId: 'mca.teros.holded', toolName: 'list-invoices', ok: true })
  await db.collection('tool_executions').insertOne({ mcaId: 'mca.teros.granola', tool: 'list-notes' })
})

describe('20261130_001_rename_third_party_mcas (MPR-REQ-2)', () => {
  it('[MPR-AC-1] up renames the ids everywhere, keeps app names and ids, drops the old catalog entries; idempotent; down restores', async () => {
    await migration.up(db)

    expect(await db.collection('apps').findOne({ appId: 'app_h' })).toMatchObject({ mcaId: 'mca.holded', name: 'holded', ownerId: 'ws1' })
    expect(await db.collection('apps').findOne({ appId: 'app_g' })).toMatchObject({ mcaId: 'mca.granola', name: 'granola' })
    expect(await db.collection('apps').findOne({ appId: 'app_o' })).toMatchObject({ mcaId: 'mca.onepassword', name: 'my-vault' })
    expect((await db.collection('apps').findOne({ appId: 'app_b' }))?.mcaId).toBe('mca.teros.bash')

    const a1 = await db.collection('agents').findOne({ agentId: 'a1' })
    expect(a1?.enabledSystemApps).toEqual(['mca.holded', 'mca.teros.ui'])
    expect(a1?.disabledSystemApps).toEqual(['mca.granola'])
    expect((await db.collection('agents').findOne({ agentId: 'a2' }))?.enabledSystemApps).toEqual(['mca.onepassword'])

    expect((await db.collection('workspaces').findOne({ workspaceId: 'ws1' }))?.settings.terosGuard.apps).toEqual(['mca.teros.bash', 'mca.holded'])
    expect((await db.collection('workspaces').findOne({ workspaceId: 'ws2' }))?.settings.terosGuard.apps).toEqual(['mca.holded'])
    expect((await db.collection('workspaces').findOne({ workspaceId: 'ws3' }))?.settings).toEqual({})

    expect(await db.collection('mca_catalog').countDocuments({ mcaId: { $regex: /^mca\.teros\.(holded|granola)$/ } })).toBe(0)
    expect(await db.collection('mca_catalog').countDocuments({ mcaId: 'mca.teros.bash' })).toBe(1)
    expect((await db.collection('mca_tool_health').findOne({}))?.mcaId).toBe('mca.holded')
    expect((await db.collection('tool_executions').findOne({}))?.mcaId).toBe('mca.granola')

    const before = [await sorted('apps', 'appId'), await sorted('agents', 'agentId'), await sorted('workspaces', 'workspaceId')]
    await migration.up(db)
    expect([await sorted('apps', 'appId'), await sorted('agents', 'agentId'), await sorted('workspaces', 'workspaceId')]).toEqual(before)

    await migration.down(db)
    expect((await db.collection('apps').findOne({ appId: 'app_h' }))?.mcaId).toBe('mca.teros.holded')
    expect((await db.collection('agents').findOne({ agentId: 'a1' }))?.disabledSystemApps).toEqual(['mca.teros.granola'])
    expect((await db.collection('workspaces').findOne({ workspaceId: 'ws1' }))?.settings.terosGuard.apps).toEqual(['mca.teros.bash', 'mca.teros.holded'])
  })

  it('[MPR-AC-2] applyThirdPartyMcaRenames (what sync-mcas runs before deleting orphans) renames installs without touching the catalog', async () => {
    await applyThirdPartyMcaRenames(db)
    expect(await db.collection('apps').countDocuments({ mcaId: { $in: ['mca.holded', 'mca.granola', 'mca.onepassword'] } })).toBe(3)
    expect(await db.collection('apps').countDocuments({ mcaId: /^mca\.teros\.(granola|holded|onepassword)$/ })).toBe(0)
    expect(await db.collection('mca_catalog').countDocuments({})).toBe(3)
  })
})
