import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import { renameStationAppDefaults } from '../../src/migrations/20261217_061_rename_station_app_defaults'
import { stationCatalogPresentation } from '../../src/services/agent-apps/station-catalog-entry'
import { McaService } from '../../src/services/mca-service'

function service(catalogName: string | null, taken: string[] = []): any {
  const svc: any = Object.create(McaService.prototype)
  svc.getMcaFromCatalog = mock(async () => (catalogName ? { name: catalogName } : null))
  svc.isAppNameAvailable = mock(async (_owner: string, name: string) => !taken.includes(name))
  return svc
}

describe('default name of a new install', () => {
  it('names an Agent App after its catalog name', async () => {
    expect(await service('Teros', ['core']).generateDefaultAppName('app.teros.core', 'ws')).toBe(
      'teros',
    )
    expect(await service('Company OS').generateDefaultAppName('app.company-os', 'ws')).toBe('company-os')
  })

  it('keeps the last id segment for an MCA', async () => {
    expect(await service('Teros Core').generateDefaultAppName('mca.teros.core', 'ws')).toBe('core')
    expect(await service('Bash', ['bash']).generateDefaultAppName('mca.teros.bash', 'ws')).toBe('bash-2')
  })
})

describe('catalog icon of a Station app without one', () => {
  const app = { name: 'x', version: '1.0.0', tools: [], stationId: 'default', stationUrl: 'http://station' }

  it('gives the four release apps an icon', () => {
    for (const appId of ['app.teros.core', 'app.company-os', 'app.teros.datetime', 'app.teros.guide']) {
      expect(stationCatalogPresentation({ ...app, appId }).icon).toBeString()
    }
    expect(stationCatalogPresentation({ ...app, appId: 'app.teros.core' }).icon).toEndWith(
      '/agent-apps/app.teros.core.svg',
    )
    expect(stationCatalogPresentation({ ...app, appId: 'app.teros.datetime' }).icon).toEndWith(
      '/mcas/mca.teros.datetime/icon.png',
    )
  })

  it('keeps the Station icon when there is one', () => {
    expect(
      stationCatalogPresentation({ ...app, appId: 'app.company-os', presentation: { icon: 'data:x' } }).icon,
    ).toBe('data:x')
  })
})

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27030'
const dbName = `${process.env.MONGODB_DATABASE ?? 'teros_test_muw'}_mig_rename_station`
let client: MongoClient
let db: Db

describe('migration 20261217_061', () => {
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
    await db.collection('apps').deleteMany({})
  })

  it('renames the old default names only where the new one is free', async () => {
    await db.collection('apps').insertMany([
      { appId: 'a1', ownerId: 'w1', mcaId: 'mca.teros.core', name: 'core' },
      { appId: 'a2', ownerId: 'w1', mcaId: 'app.teros.core', name: 'core-2' },
      { appId: 'a3', ownerId: 'w1', mcaId: 'app.company-os', name: 'company-os' },
      { appId: 'a4', ownerId: 'w2', mcaId: 'app.company-os', name: 'company-os-2' },
      { appId: 'a5', ownerId: 'w3', mcaId: 'app.teros.core', name: 'my-core' },
      { appId: 'a6', ownerId: 'w4', mcaId: 'app.teros.core', name: 'core-2' },
      { appId: 'a7', ownerId: 'w4', mcaId: 'mca.x', name: 'teros' },
      { appId: 'a9', ownerId: 'w6', mcaId: 'app.teros.core', name: 'teros-core-for-apps' },
      { appId: 'a8', ownerId: 'w5', mcaId: 'app.teros.core', name: 'core-3', relayOf: 'x' },
    ])
    await renameStationAppDefaults(db)
    const names = Object.fromEntries(
      (await db.collection('apps').find().toArray()).map((a) => [a.appId, a.name]),
    )
    expect(names).toEqual({
      a1: 'core',
      a2: 'teros',
      a3: 'company-os',
      a4: 'company-os',
      a5: 'my-core',
      a6: 'core-2',
      a7: 'teros',
      a9: 'teros',
      a8: 'core-3',
    })
    expect(await renameStationAppDefaults(db)).toEqual([])
  })
})
