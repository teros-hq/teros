/**
 * App dependencies (APPDEP) through the real handlers and McaService, over the
 * private test mongod (MONGODB_URI / MONGODB_DATABASE).
 * Spec: docs/specs/mca/app-dependencies.md
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WsHandlerContext } from '@teros/shared'
import { type Db, MongoClient } from 'mongodb'
import { createDependencyHandlers } from '../../src/handlers/domains/app/dependencies'
import { createInstallAppHandler } from '../../src/handlers/domains/app/install'
import { createUninstallAppHandler } from '../../src/handlers/domains/app/uninstall'
import { createUpdateMcaHandler } from '../../src/handlers/domains/app/update-mca'
import { createInstallWorkspaceAppHandler } from '../../src/handlers/domains/workspace/install-app'
import { handleAppInstall } from '../../src/routes/mca-resources-handlers'
import { recordStationDependencies } from '../../src/services/app-dependencies'
import { McaService } from '../../src/services/mca-service'
import { setStationAccess } from '../../src/services/station-access'

const uri = process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27030'
const dbName = (process.env.MONGODB_DATABASE ?? 'teros_test_muw') + '_app_deps'
const WS = 'work_a'
const USER = 'user_owner'
const AGENT = 'agent_super'

let client: MongoClient
let db: Db
let service: McaService

const workspaceService = {
  canAccess: async (ws: string, user: string) => ws === WS && user === USER,
  canWrite: async (ws: string, user: string) => ws === WS && user === USER,
  canAdmin: async (ws: string, user: string) => ws === WS && user === USER,
  getWorkspace: async (ws: string) => (ws === WS ? { workspaceId: WS, ownerId: USER, volumeId: 'vol_a' } : null),
} as any

const as = (userId = USER) => ({ userId }) as WsHandlerContext
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.code)
const mca = (mcaId: string, extra: Record<string, unknown> = {}) => ({
  mcaId,
  name: mcaId.split('.').pop(),
  status: 'active',
  availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
  ...extra,
})
const installed = async () =>
  (await db.collection('apps').find({ ownerId: WS, status: 'active' }).toArray()).map((a) => a.mcaId).sort()
const grantsOf = async (agentId: string) =>
  (await db.collection('agent_app_access').find({ agentId }).toArray()).map((g) => g.appId).sort()
const appIdOf = async (mcaId: string) => (await db.collection('apps').findOne({ ownerId: WS, mcaId }))?.appId as string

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
  await db.collection('users').insertOne({ userId: USER, role: 'admin', privateWorkspaceId: WS })
  await db.collection('agents').insertOne({ agentId: AGENT, name: 'Iria', ownerId: USER, workspaceId: null, status: 'active' })
  await db.collection('mca_catalog').insertMany([
    mca('mca.test.os', { dependencies: ['mca.test.core'], dependencyReasons: { 'mca.test.core': 'Gives it: agents' } }),
    mca('mca.test.core'),
    mca('mca.test.loop-a', { dependencies: ['mca.test.loop-b'] }),
    mca('mca.test.loop-b', { dependencies: ['mca.test.loop-a'] }),
    mca('mca.test.locked', { dependencies: ['mca.test.admin-only'] }),
    mca('mca.test.admin-only', { availability: { enabled: false, multi: false, role: 'user' } }),
  ])
  service = new McaService(db, { workspaceService })
})

describe('APPDEP-REQ-1 — the catalog keeps what a Station app depends on', () => {
  it('[APPDEP-AC-1] writes ids and reasons from the manifest requires, and keeps them when it cannot read it', async () => {
    await db.collection('mca_catalog').insertOne(mca('app.test-os'))
    const requires = [{ name: 'agents', tools: ['list-agents'], suggest: 'app.teros.core' }]
    await recordStationDependencies(db, 'app.test-os', async () => ({ id: 'app.test-os', requires }))
    const row = async () => db.collection('mca_catalog').findOne({ mcaId: 'app.test-os' })
    expect((await row())?.dependencies).toEqual(['app.teros.core'])
    expect((await row())?.dependencyReasons).toEqual({ 'app.teros.core': 'Gives it: agents' })
    expect((await row())?.optionalDependencies).toEqual([])
    await recordStationDependencies(db, 'app.test-os', async () => {
      throw new Error('Station down')
    })
    expect((await row())?.dependencies).toEqual(['app.teros.core'])
  })
})

describe('APPDEP-REQ-2, APPDEP-REQ-4 — installing brings the dependencies', () => {
  it('[APPDEP-AC-3] workspace.install-app installs the dependency first, answers it and grants both to the superagent', async () => {
    const install = createInstallWorkspaceAppHandler(workspaceService, service)
    const res = (await install(as(), { workspaceId: WS, mcaId: 'mca.test.os' })) as any
    expect(await installed()).toEqual(['mca.test.core', 'mca.test.os'])
    expect(res.dependencies).toEqual([
      expect.objectContaining({ mcaId: 'mca.test.core', action: 'install', reason: 'Gives it: agents', appId: await appIdOf('mca.test.core') }),
    ])
    const core = await db.collection('apps').findOne({ mcaId: 'mca.test.core' })
    const os = await db.collection('apps').findOne({ mcaId: 'mca.test.os' })
    expect(String(core?.createdAt) <= String(os?.createdAt)).toBe(true)
    expect(await grantsOf(AGENT)).toEqual([await appIdOf('mca.test.core'), await appIdOf('mca.test.os')].sort())
  })

  it('[APPDEP-AC-3] app.install keeps a dependency already there and installs nothing on a refused plan', async () => {
    const install = createInstallAppHandler(service)
    await createInstallWorkspaceAppHandler(workspaceService, service)(as(), { workspaceId: WS, mcaId: 'mca.test.core' })
    const coreId = await appIdOf('mca.test.core')
    const res = (await install(as(), { mcaId: 'mca.test.os' })) as any
    expect(res.dependencies).toEqual([expect.objectContaining({ mcaId: 'mca.test.core', action: 'present', appId: coreId })])
    expect(await installed()).toEqual(['mca.test.core', 'mca.test.os'])

    expect(await code(install(as(), { mcaId: 'mca.test.loop-a' }))).toBe('DEPENDENCY_CYCLE')
    expect(await code(install(as(), { mcaId: 'mca.test.locked' }))).toBe('DEPENDENCY_UNAVAILABLE')
    expect(await installed()).toEqual(['mca.test.core', 'mca.test.os'])
  })

  it('[APPDEP-AC-3] app.plan-install answers the plan and writes nothing', async () => {
    const h = createDependencyHandlers(service, workspaceService)
    const res = (await h.planInstall(as(), { mcaId: 'mca.test.os', workspaceId: WS })) as any
    expect(res.dependencies).toEqual([
      { mcaId: 'mca.test.core', name: 'core', reason: 'Gives it: agents', requiredBy: 'os', action: 'install' },
    ])
    expect(await installed()).toEqual([])
    expect(await code(h.planInstall(as(), { mcaId: 'mca.test.loop-a', workspaceId: WS }))).toBe('DEPENDENCY_CYCLE')
    expect(await code(h.planInstall(as('stranger'), { mcaId: 'mca.test.os', workspaceId: WS }))).toBe('ACCESS_DENIED')
  })

  it('[APPDEP-AC-3] every install path goes through the resolver', () => {
    const src = join(import.meta.dir, '../../src')
    const files = readdirSync(src, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && !f.includes('.test.'))
    const installing = files.filter((f) => {
      const text = readFileSync(join(src, f), 'utf8')
      return /\b(mcaService|mcas|this\.deps\.mcas)\.(createApp|createWorkspaceApp)\(/.test(text)
    })
    const exempt = ['services/dev-seed.ts', 'services/devmode/remote-pairing.ts', 'services/app-dependencies.ts']
    for (const f of installing.filter((f) => !exempt.includes(f.split('\\').join('/')))) {
      expect([f, readFileSync(join(src, f), 'utf8').includes('installWithDependencies(')]).toEqual([f, true])
    }
    expect(installing.length).toBeGreaterThanOrEqual(6)
  })
})

describe('APPDEP-REQ-4 — an agent granted the app gets what it depends on', () => {
  it('[APPDEP-AC-4] grants the installed dependency once, leaves an existing grant, and does not loop', async () => {
    const add = async (appId: string, mcaId: string) =>
      db.collection('apps').insertOne({
        appId, mcaId, name: mcaId, ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: USER, status: 'active',
        createdAt: new Date().toISOString(),
      })
    await add('app_os', 'mca.test.os')
    await add('app_core', 'mca.test.core')
    await add('app_la', 'mca.test.loop-a')
    await add('app_lb', 'mca.test.loop-b')
    await db.collection('agents').insertOne({ agentId: 'agent_b', name: 'B', ownerId: USER, workspaceId: WS, status: 'active' })

    await service.grantAccess({ agentId: 'agent_b', appId: 'app_os', grantedBy: USER })
    expect(await grantsOf('agent_b')).toEqual(['app_core', 'app_os'])
    const first = await db.collection('agent_app_access').findOne({ agentId: 'agent_b', appId: 'app_core' })
    await service.grantAccess({ agentId: 'agent_b', appId: 'app_os', grantedBy: USER })
    expect((await db.collection('agent_app_access').findOne({ agentId: 'agent_b', appId: 'app_core' }))?.grantedAt).toBe(first?.grantedAt)

    await service.grantAccess({ agentId: 'agent_b', appId: 'app_la', grantedBy: USER })
    expect(await grantsOf('agent_b')).toEqual(['app_core', 'app_la', 'app_lb', 'app_os'])
  })
})

describe('APPDEP-REQ-5 — an app others need is not removed or disabled in silence', () => {
  it('[APPDEP-AC-5] uninstall is refused naming the dependent, then removes with force or with another installation left', async () => {
    await createInstallWorkspaceAppHandler(workspaceService, service)(as(), { workspaceId: WS, mcaId: 'mca.test.os' })
    const coreId = await appIdOf('mca.test.core')
    const uninstall = createUninstallAppHandler(service)
    const deps = createDependencyHandlers(service, workspaceService)

    expect(((await deps.listDependents(as(), { appId: coreId })) as any).dependents).toEqual([
      { appId: await appIdOf('mca.test.os'), name: 'os', mcaId: 'mca.test.os' },
    ])
    await expect(uninstall(as(), { appId: coreId })).rejects.toMatchObject({ code: 'HAS_DEPENDENTS', message: expect.stringContaining('os needs') })
    expect(await installed()).toEqual(['mca.test.core', 'mca.test.os'])

    await db.collection('mca_catalog').updateOne({ mcaId: 'mca.test.core' }, { $set: { 'availability.multi': true } })
    await db.collection('apps').insertOne({
      appId: 'app_core2', mcaId: 'mca.test.core', name: 'core-2', ownerId: WS, ownerType: 'workspace', scope: 'shared',
      installedBy: USER, status: 'active',
    })
    expect(((await deps.listDependents(as(), { appId: coreId })) as any).dependents).toEqual([])
    await uninstall(as(), { appId: coreId })
    await expect(uninstall(as(), { appId: 'app_core2' })).rejects.toMatchObject({ code: 'HAS_DEPENDENTS' })
    await uninstall(as(), { appId: 'app_core2', force: true })
    expect(await installed()).toEqual(['mca.test.os'])
  })

  it('[APPDEP-AC-5] disabling an MCA installed apps depend on is refused unless forced', async () => {
    await createInstallWorkspaceAppHandler(workspaceService, service)(as(), { workspaceId: WS, mcaId: 'mca.test.os' })
    const update = createUpdateMcaHandler(service, db)
    await expect(update(as(), { mcpId: 'mca.test.core', updates: { enabled: false } })).rejects.toMatchObject({
      code: 'HAS_DEPENDENTS',
    })
    expect((await db.collection('mca_catalog').findOne({ mcaId: 'mca.test.core' }))?.availability?.enabled).toBe(true)
    expect(await code(update(as(), { mcpId: 'mca.test.core', updates: { enabled: false }, force: true }))).not.toBe('HAS_DEPENDENTS')
  })
})

describe('APPDEP-REQ-7 — installing links the suggested app when it is the only one that fits', () => {
  const requires = [
    { name: 'agents', tools: ['list-agents'], optional: true, suggest: 'mca.test.core' },
    { name: 'mail', tools: ['send'], optional: true },
  ]
  const station = {
    servesApp: () => true,
    getStaticToolsForMca: (mcaId: string) => (mcaId === 'mca.test.core' ? [{ name: 'list-agents' }] : []),
    getAppRequirements: async (appId: string) => ((await db.collection('apps').findOne({ appId }))?.mcaId === 'mca.test.os' ? requires : []),
    stationIdOf: async () => 'stn_test',
    ensureAgentPolicy: async () => {},
  }
  const links = async () =>
    (await db.collection('agent_apps_bindings').find({}).toArray()).map((b) => [b.installationId, b.bindingName, b.targetInstallationId])

  beforeEach(() => setStationAccess(station as never))
  afterAll(() => setStationAccess(null))

  it('[APPDEP-AC-8] links the one candidate of the suggested app, says so, and leaves a requirement without one alone', async () => {
    const res = (await createInstallWorkspaceAppHandler(workspaceService, service)(as(), { workspaceId: WS, mcaId: 'mca.test.os' })) as any
    const os = await appIdOf('mca.test.os')
    const core = await appIdOf('mca.test.core')
    expect(res.linked).toEqual([{ requirement: 'agents', targetAppId: core, targetName: 'core' }])
    expect(await links()).toEqual([[os, 'agents', core]])
  })

  it('[APPDEP-AC-8] links nothing when two installations fit', async () => {
    await db.collection('mca_catalog').updateOne({ mcaId: 'mca.test.core' }, { $set: { 'availability.multi': true } })
    for (const appId of ['app_core1', 'app_core2']) {
      await db.collection('apps').insertOne({
        appId, mcaId: 'mca.test.core', name: appId, ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: USER, status: 'active',
      })
    }
    const res = (await createInstallWorkspaceAppHandler(workspaceService, service)(as(), { workspaceId: WS, mcaId: 'mca.test.os' })) as any
    expect(res.linked).toEqual([])
    expect(await links()).toEqual([])
  })
})

describe('APPDEP-REQ-4 — an agent installing an app the workspace already has', () => {
  const call = async (body: Record<string, unknown>) => {
    let status = 0
    let payload: any = null
    const res = {
      writeHead: (s: number) => {
        status = s
      },
      end: (text: string) => {
        payload = JSON.parse(text)
      },
    }
    await handleAppInstall(res as never, { userId: USER, channelId: 'ch_test' } as never, db, body as never, service)
    return { status, payload }
  }

  it('[APPDEP-AC-9] answers the existing installation and grants it, and installs another one only when named', async () => {
    await db.collection('mca_catalog').updateOne({ mcaId: 'mca.test.core' }, { $set: { 'availability.multi': true } })
    await db.collection('apps').insertOne({
      appId: 'app_core1', mcaId: 'mca.test.core', name: 'core', ownerId: WS, ownerType: 'workspace', scope: 'shared', installedBy: USER, status: 'active',
    })
    const again = await call({ mcaId: 'mca.test.core' })
    expect(again.status).toBe(200)
    expect(again.payload).toMatchObject({ appId: 'app_core1', alreadyInstalled: true })
    expect(again.payload.message).toContain('already installed in this workspace as "core"')
    expect(await grantsOf(AGENT)).toEqual(['app_core1'])
    expect(await installed()).toEqual(['mca.test.core'])

    const another = await call({ mcaId: 'mca.test.core', name: 'core-two' })
    expect(another.status).toBe(201)
    expect(await installed()).toEqual(['mca.test.core', 'mca.test.core'])
  })
})
