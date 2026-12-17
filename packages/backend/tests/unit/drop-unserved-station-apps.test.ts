import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { type Db, MongoClient } from 'mongodb'
import { MCA_MOVES } from '@teros/shared'
import helloMigration from '../../src/migrations/20261217_051_drop_hello_station_app'
import {
  dropUnservedStationApps,
  RELEASE_STATION_APP_IDS,
  UNSERVED_STATION_APP_IDS,
} from '../../src/migrations/20261217_041_drop_unserved_station_apps'

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27030'
const dbName = `${process.env.MONGODB_DATABASE ?? 'teros_test_muw'}_mig_unserved`
const now = '2026-12-16T10:00:00.000Z'

let client: MongoClient
let db: Db

function stationRow(mcaId: string) {
  return { mcaId, name: mcaId, status: 'active', availability: { hidden: true }, runtime: { transport: 'agent-apps', stationId: 'stn_local' } }
}

async function rc2Catalog(): Promise<void> {
  const ids = [...new Set([...RELEASE_STATION_APP_IDS, ...MCA_MOVES.map((m) => m.appId), 'app.hello'])]
  await db.collection('mca_catalog').insertMany(ids.map(stationRow))
  await db.collection('mca_catalog').insertMany([
    { mcaId: 'mca.teros.core', name: 'Teros Core', status: 'active', runtime: { transport: 'docker' } },
    { mcaId: 'mca.teros.bash', name: 'Bash', status: 'active', runtime: { transport: 'docker' } },
  ])
}

async function catalogIds(): Promise<string[]> {
  return ((await db.collection('mca_catalog').distinct('mcaId')) as string[]).sort()
}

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
  await db.dropDatabase()
})

describe('20261217_041 drop unserved Station apps', () => {
  it('every move replacement but core, datetime and guide is unserved', () => {
    expect(UNSERVED_STATION_APP_IDS).toContain('app.teros.bash')
    expect(UNSERVED_STATION_APP_IDS).toContain('app.hello')
    expect(UNSERVED_STATION_APP_IDS.some((id) => id.startsWith('app.mca.'))).toBe(true)
    for (const id of RELEASE_STATION_APP_IDS) expect(UNSERVED_STATION_APP_IDS).not.toContain(id)
  })

  it('an rc.2 catalog ends with the four apps and the MCAs, twice in a row', async () => {
    await rc2Catalog()
    const first = await dropUnservedStationApps(db)
    expect(first).toEqual({ catalogRemoved: UNSERVED_STATION_APP_IDS.length, keptInstalled: [] })
    const expected = [...RELEASE_STATION_APP_IDS, 'mca.teros.bash', 'mca.teros.core'].sort()
    expect(await catalogIds()).toEqual(expected)
    expect(await dropUnservedStationApps(db)).toEqual({ catalogRemoved: 0, keptInstalled: [] })
    expect(await catalogIds()).toEqual(expected)
  })

  it('an unserved app someone has installed keeps its row, disabled, so no move points at it', async () => {
    await rc2Catalog()
    await db.collection('apps').insertOne({ appId: 'app_bash_moved', mcaId: 'app.teros.bash', ownerId: 'work_a', createdAt: now })

    const result = await dropUnservedStationApps(db)

    expect(result.keptInstalled).toEqual(['app.teros.bash'])
    const row = await db.collection('mca_catalog').findOne({ mcaId: 'app.teros.bash' })
    expect(row?.status).toBe('disabled')
    expect(row?.availability?.hidden).toBe(true)
    expect(await db.collection('apps').countDocuments()).toBe(1)
    expect((await db.collection('mca_catalog').findOne({ mcaId: 'app.teros.core' }))?.status).toBe('active')
  })

  it('leaves Station rows of other apps alone', async () => {
    await db.collection('mca_catalog').insertOne(stationRow('app.someone-else'))
    await dropUnservedStationApps(db)
    expect(await catalogIds()).toEqual(['app.someone-else'])
  })
})

describe('20261217_051 drop the Hello Station app', () => {
  it('removes the Hello row on an install where 041 already ran, and keeps an installed one disabled', async () => {
    await db.collection('mca_catalog').insertMany([stationRow('app.hello'), stationRow('app.company-os')])
    await helloMigration.up(db)
    expect(await catalogIds()).toEqual(['app.company-os'])

    await db.collection('mca_catalog').insertOne(stationRow('app.hello'))
    await db.collection('apps').insertOne({ appId: 'app_hello', mcaId: 'app.hello', ownerId: 'work_a', createdAt: now })
    await helloMigration.up(db)
    const row = await db.collection('mca_catalog').findOne({ mcaId: 'app.hello' })
    expect(row?.status).toBe('disabled')
    expect(row?.availability?.hidden).toBe(true)
  })
})
