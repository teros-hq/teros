/**
 * Binding the requirements of an Agent App (AASTN-REQ-15), over the private
 * test mongod (MONGODB_URI / MONGODB_DATABASE).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import type { WsHandlerContext } from '@teros/shared'
import { MongoClient, type Db } from 'mongodb'
import { createBindingHandlers } from '../../src/handlers/domains/app/bindings'
import { config } from '../../src/config'
import { BINDINGS_COLLECTION, requirementsOf, stationDataDb } from '../../src/services/agent-apps-bindings'
import { McaService } from '../../src/services/mca-service'

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27030'
const dbName = (process.env.MONGODB_DATABASE ?? 'teros_test_muw') + '_aa_bindings'
const STATION = 'teros-test'
const REQUIRES = [{ name: 'agents', tools: ['list-agents'], suggest: 'app.teros.core', optional: true }]

let client: MongoClient
let db: Db

const workspaceService = {
  canAccess: async (ws: string, user: string) => ws === 'work_a' && ['admin', 'member'].includes(user),
  canAdmin: async (_ws: string, user: string) => user === 'admin',
} as any

const tools: Record<string, string[]> = {
  'app.company-os': ['get-org-chart'],
  'app.teros.core': ['list-agents'],
  'app.hello': ['greet'],
}
const source = {
  getAppRequirements: async (appId: string) =>
    appId === 'app_cos' ? requirementsOf({ requires: REQUIRES }) : appId === 'app_local' ? null : [],
  stationIdOf: async () => STATION,
  servesApp: (mcaId: string) => mcaId in tools,
  getStaticToolsForMca: (mcaId: string) => (tools[mcaId] ?? []).map((name) => ({ name })),
} as any

const app = (appId: string, mcaId: string, ownerId = 'work_a') => ({
  appId, mcaId, name: appId, ownerId, ownerType: 'workspace', scope: 'shared', installedBy: 'admin', status: 'active',
})
const as = (userId: string) => ({ userId }) as WsHandlerContext
const stored = () => db.collection(BINDINGS_COLLECTION).find({}, { projection: { _id: 0, boundAt: 0 } }).toArray()

let service: McaService
let h: ReturnType<typeof createBindingHandlers>
const bind = (targetAppId: string, over: Record<string, unknown> = {}, user = 'admin') =>
  h.set(as(user), { appId: 'app_cos', requirement: 'agents', targetAppId, ...over })
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.code)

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
  await db.collection('apps').insertMany([
    app('app_cos', 'app.company-os'),
    app('app_core', 'app.teros.core'),
    app('app_hello', 'app.hello'),
    app('app_local', 'mca.teros.bash'),
    app('app_far', 'app.teros.core', 'work_b'),
  ])
  service = new McaService(db, { workspaceService })
  h = createBindingHandlers(db, service, source, workspaceService)
})

describe('AASTN-REQ-15 — a person binds, strictly', () => {
  it('[AASTN-AC-22] lists the requirement and its candidates, binding nothing by itself', async () => {
    const res = await h.list(as('member'), { appId: 'app_cos' })
    expect(res).toEqual({
      appId: 'app_cos',
      canManage: false,
      requirements: [
        { ...REQUIRES[0], binding: null, candidates: [{ appId: 'app_core', name: 'app_core', mcaId: 'app.teros.core' }] },
      ],
    } as any)
    expect(await stored()).toEqual([])
    expect((await h.list(as('admin'), { appId: 'app_local' })).requirements).toEqual([])
  })

  it('[AASTN-AC-22] binds to the named installation under the Station id, replaces it and unbinds', async () => {
    await db.collection('apps').insertOne(app('app_core2', 'app.teros.core'))
    const res = await bind('app_core')
    expect(res.requirements[0].binding).toEqual({
      targetAppId: 'app_core', target: { appId: 'app_core', name: 'app_core', mcaId: 'app.teros.core' }, problem: null,
    })
    await bind('app_core2')
    expect(await stored()).toEqual([
      { stationId: STATION, installationId: 'app_cos', bindingName: 'agents', targetInstallationId: 'app_core2' },
    ])
    expect(await h.remove(as('admin'), { appId: 'app_cos', requirement: 'agents' })).toEqual({ appId: 'app_cos', removed: true })
    expect(await stored()).toEqual([])
  })

  it('[AASTN-AC-23] refuses whoever cannot manage the app and every target that cannot fulfil it', async () => {
    expect(await code(bind('app_core', {}, 'member'))).toBe('ACCESS_DENIED')
    expect(await code(h.remove(as('member'), { appId: 'app_cos', requirement: 'agents' }))).toBe('ACCESS_DENIED')
    expect(await code(bind('app_core', {}, 'stranger'))).toBe('ACCESS_DENIED')
    expect(await code(bind('app_core', { requirement: 'mail' }))).toBe('REQUIREMENT_NOT_FOUND')
    expect(await code(bind('app_cos'))).toBe('INVALID_TARGET')
    expect(await code(bind('app_gone'))).toBe('TARGET_MISSING')
    expect(await code(bind('app_far'))).toBe('TARGET_OTHER_WORKSPACE')
    expect(await code(bind('app_local'))).toBe('TARGET_NOT_SERVED')
    expect(await code(bind('app_hello'))).toBe('TARGET_LACKS_TOOLS')
    expect(await stored()).toEqual([])
  })

  it('[AASTN-AC-24] keeps a Binding to an uninstalled target as broken, with another one present', async () => {
    await db.collection('apps').insertOne(app('app_core2', 'app.teros.core'))
    await bind('app_core')
    expect(await service.deleteApp('app_core', 'admin')).toEqual({ success: true })
    const [req] = (await h.list(as('admin'), { appId: 'app_cos' })).requirements
    expect(req.binding).toEqual({ targetAppId: 'app_core', target: null, problem: 'target_missing' })
    expect(req.candidates.map((c) => c.appId)).toEqual(['app_core2'])
    expect((await stored())[0].targetInstallationId).toBe('app_core')

    expect(await service.deleteApp('app_cos', 'admin')).toEqual({ success: true })
    expect(await stored()).toEqual([])
  })

  it('a Station that does not answer is an error, not an app without requirements', async () => {
    const down = { ...source, getAppRequirements: async () => { throw new Error('Station down') } }
    const broken = createBindingHandlers(db, service, down, workspaceService)
    await expect(broken.list(as('admin'), { appId: 'app_cos' })).rejects.toThrow('Station down')
  })
})

describe('AASTN-REQ-16 — Bindings follow the Station database setting', () => {
  it('[AASTN-AC-29] set, Teros binds and uninstalls in the Station database and leaves the Teros one alone', async () => {
    const own = client.db(`${dbName}_agentapps`)
    await own.dropDatabase()
    const settings = config.agentApps as { stationDatabase?: string }
    const before = settings.stationDatabase
    settings.stationDatabase = own.databaseName
    try {
      const inOwn = createBindingHandlers(db, service, source, workspaceService, own.databaseName)
      await inOwn.set(as('admin'), { appId: 'app_cos', requirement: 'agents', targetAppId: 'app_core' })
      expect(await own.collection(BINDINGS_COLLECTION).countDocuments({ installationId: 'app_cos' })).toBe(1)
      expect(await stored()).toEqual([])
      expect((await inOwn.list(as('admin'), { appId: 'app_cos' })).requirements[0].binding?.targetAppId).toBe('app_core')

      expect(await service.deleteApp('app_cos', 'admin')).toEqual({ success: true })
      expect(await own.collection(BINDINGS_COLLECTION).countDocuments()).toBe(0)
    } finally {
      settings.stationDatabase = before
      await own.dropDatabase()
    }
  })

  async function withStationDb(fake: Record<string, unknown>, run: () => Promise<void>) {
    const settings = config.agentApps as { stationDatabase?: string }
    const before = settings.stationDatabase
    const realDb = client.db.bind(client)
    settings.stationDatabase = 'refuses'
    ;(client as any).db = (name?: string) => (name === 'refuses' ? { collection: () => fake } : realDb(name))
    try {
      await run()
    } finally {
      ;(client as any).db = realDb
      settings.stationDatabase = before
    }
  }

  it('a Mongo user with no role on the Station database: the uninstall deletes nothing and names the remedy', async () => {
    await db.collection('agent_app_access').insertOne({ agentId: 'agent_1', appId: 'app_core' } as any)
    let deletes = 0
    await withStationDb(
      {
        updateOne: async () => {
          throw new Error('not authorized on refuses to execute command { update: "agent_apps_preflight", updates: [ { q: { _id: "teros" } } ], lsid: { id: UUID("0f1e") } }')
        },
        deleteMany: async () => { deletes++ },
      },
      async () => {
        const res = await service.deleteApp('app_core', 'admin')
        expect(res.success).toBe(false)
        expect(res.error).toContain('cannot write the Station database "refuses" (not authorized on refuses)')
        expect(res.error).toContain('scripts/security/mongo-create-users.sh')
        expect(res.error).not.toContain('lsid')
        expect(res.error).not.toContain('{')
      },
    )
    expect(deletes).toBe(0)
    expect(await db.collection('apps').countDocuments({ appId: 'app_core' })).toBe(1)
    expect(await db.collection('agent_app_access').countDocuments({ appId: 'app_core' })).toBe(1)
    expect(await service.deleteApp('app_core', 'admin')).toEqual({ success: true })
    expect(await db.collection('apps').countDocuments({ appId: 'app_core' })).toBe(0)
    expect(await db.collection('agent_app_access').countDocuments({ appId: 'app_core' })).toBe(0)
  })

  it('a Bindings delete that fails after the check leaves the app and its grants, so the uninstall can be retried', async () => {
    await db.collection('agent_app_access').insertOne({ agentId: 'agent_1', appId: 'app_core' } as any)
    await withStationDb(
      {
        updateOne: async () => ({}),
        deleteMany: async () => { throw new Error('connection reset') },
      },
      async () => {
        await expect(service.deleteApp('app_core', 'admin')).rejects.toThrow('connection reset')
      },
    )
    expect(await db.collection('apps').countDocuments({ appId: 'app_core' })).toBe(1)
    expect(await db.collection('agent_app_access').countDocuments({ appId: 'app_core' })).toBe(1)
    expect(await service.deleteApp('app_core', 'admin')).toEqual({ success: true })
  })

  it('[AASTN-AC-29] unset, the Station database is the Teros one', () => {
    expect(stationDataDb(db, undefined)).toBe(db)
    expect(stationDataDb(db, '')).toBe(db)
    expect(stationDataDb(db, 'agentapps').databaseName).toBe('agentapps')
  })
})
