/**
 * Unit — mca-manager.spawn-impl: buildExecutionConfig + spawnContainer (TER-471).
 *
 * Mocked boundary: `McaHttpClient` (via mock.module — the HTTP discovery) and
 * the fake SpawnContext with controllable containerManager/volumeService/
 * secretsManager. The rest (env interpolation, tool kebab-case, MONGODB_URI
 * replace, derivation of MCA_BACKEND_URL) is the real code.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { delimiter, join } from 'path'
import { MCA_AUTH_REVISION } from '@teros/shared'

const listToolsMock = mock(async () => ({
  tools: [] as Array<{ name: string; description?: string; parameters?: { properties?: Record<string, unknown>; required?: string[] } }>,
}))
const healthCheckMock = mock(async (): Promise<{ status: string; authRevision?: number }> => ({
  status: 'ready',
  authRevision: MCA_AUTH_REVISION,
}))
const httpClientInstances: Array<{ baseUrl: string }> = []
const httpClientSigningSecrets: Array<string | undefined> = []

// Capture the REAL module before mocking: `bun test tests/` runs all
// files in the same process and mock.module persists — without the afterAll
// restore, the real McaHttpClient test (signal propagation) receives the fake.
const realMcaHttpClientModule = { ...(await import('../../src/services/mca-http-client')) }

mock.module('../../src/services/mca-http-client', () => ({
  McaHttpClient: class {
    baseUrl: string
    constructor(opts: { baseUrl: string; signingSecret?: string }) {
      this.baseUrl = opts.baseUrl
      httpClientInstances.push({ baseUrl: opts.baseUrl })
      httpClientSigningSecrets.push(opts.signingSecret)
    }
    listTools = listToolsMock
    healthCheck = healthCheckMock
  },
}))

afterAll(() => {
  mock.module('../../src/services/mca-http-client', () => realMcaHttpClientModule)
})

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { SpawnContext } from '../../src/services/mca-manager.spawn'
import { buildExecutionConfig, spawnContainer } from '../../src/services/mca-manager.spawn-impl'
import type { App, McpCatalogEntry } from '../../src/types/database'

const APP_ID = 'app_0123456789abcdef'
const WORKSPACE_ID = 'work_aaaaaaaaaaaaaaaa'

function makeApp(overrides: Partial<App> = {}): App {
  return {
    appId: APP_ID,
    name: 'bash',
    mcaId: 'mca.teros.bash',
    ownerId: WORKSPACE_ID,
    ownerType: 'workspace',
    ...overrides,
    // biome-ignore lint/suspicious/noExplicitAny: partial DB type fixture
  } as any
}

function makeMca(overrides: Record<string, unknown> = {}): McpCatalogEntry {
  const mcaId = (overrides.mcaId as string) ?? 'mca.teros.bash'
  const network =
    overrides.network ??
    (mcaId === 'mca.teros.feedback'
      ? 'internal'
      : mcaId === 'mca.teros.bash' || mcaId === 'mca.teros.http' || mcaId === 'mca.netlify' || mcaId === 'mca.make'
        ? 'egress'
        : 'none')
  return {
    mcaId,
    network,
    execution: { command: 'bun', args: ['index.ts'], cwd: 'mca.teros.bash' },
    ...overrides,
    // biome-ignore lint/suspicious/noExplicitAny: partial catalog fixture
  } as any
}

interface CtxOptions {
  withConnectionManager?: boolean
  secrets?: Record<string, unknown> | undefined
  userAuth?: Record<string, unknown> | null
  authManagerThrows?: boolean
  workspaceVolumeHostPath?: string
}

function makeCtx(opts: CtxOptions = {}): {
  ctx: SpawnContext
  getOrStartMock: ReturnType<typeof mock>
} {
  const getOrStartMock = mock(async (_mcaId: string, _options: unknown) => ({
    name: 'mca-teros-bash',
    mcaId: 'mca.teros.bash',
    hostPort: 4000,
    containerPort: 3000,
    status: 'running' as const,
    startedAt: new Date(),
    lastUsed: new Date(),
    baseUrl: 'http://localhost:4000',
  }))

  const volumeHostPath = opts.workspaceVolumeHostPath ?? '/srv/volumes/vol_work_1'
  const volumeService = {
    db: {
      collection: () => ({
        findOne: async (filter: { workspaceId: string }) =>
          filter.workspaceId === WORKSPACE_ID ? { workspaceId: WORKSPACE_ID, volumeId: 'vol_work_1' } : null,
      }),
    },
    getVolume: async (id: string) => (id === 'vol_work_1' ? { hostPath: volumeHostPath } : null),
    resolveVolumeMounts: mock(async () => [
      { hostPath: '/srv/volumes/vol_work_1', containerPath: '/workspace', readOnly: false },
    ]),
  }

  const authManager = {
    get: mock(async () => {
      if (opts.authManagerThrows) throw new Error('decrypt failed')
      return opts.userAuth === undefined ? { token: 'user-tok' } : opts.userAuth
    }),
  }

  const ctx: SpawnContext = {
    mcas: new Map(),
    // biome-ignore lint/suspicious/noExplicitAny: minimal service fake
    mcaService: { workspaceService: {
      getWorkspace: async (id: string) => (id === WORKSPACE_ID ? { workspaceId: WORKSPACE_ID, volumeId: 'vol_work_1' } : null),
    }, authManager } as any,
    // biome-ignore lint/suspicious/noExplicitAny: minimal manager fake.
    // getRequestSigningSecret/stop: spawn-impl signs HTTP requests with the
    // per-container signing key from getRequestSigningSecret (see MCAKEY-REQ-2
    // and incident-2026-08-14 Layer B) and may stop+restart to get a fresh one.
    containerManager: {
      getOrStart: getOrStartMock,
      getRequestSigningSecret: mock(() => 'test-request-signing-secret'),
      stop: mock(async () => {}),
      // stdio callback-token registration (401 storm fix, 2026-09-20..24) —
      // buildExecutionConfig registers a per-app token for stdio MCAs.
      registerCallbackToken: mock(() => {}),
      unregisterCallbackToken: mock(() => {}),
    } as any,
    httpClients: new Map(),
    connectionManager: opts.withConnectionManager === false
      ? undefined
      // biome-ignore lint/suspicious/noExplicitAny: minimal fake
      : ({ registerPendingConnection: mock(() => 'ws-token-123') } as any),
    isShuttingDown: false,
    containerBackendHost: 'host.docker.internal',
    // Mongo host is DISTINCT from the backend host: Mongo is loopback-published on
    // the host, so internal MCAs reach it via the compose service DNS `mongodb`, not
    // via the bridge gateway (host.docker.internal). See mca-manager.ts.
    containerMongoHost: 'mongodb',
    // biome-ignore lint/suspicious/noExplicitAny: required partial config
    config: {
      mcaBasePath: '/srv/teros/mcas',
      serverPort: 10001,
      // getMcaFresh mirrors mca here: the SUT reads secrets fresh from disk since 031c1ba7f,
      // but in tests both entry points return the same fake secrets.
      secretsManager: {
        mca: mock(() => opts.secrets ?? { api_key: 'K1', vacio: null }),
        getMcaFresh: mock(() => opts.secrets ?? { api_key: 'K1', vacio: null }),
      },
      volumeService,
    } as any,
    setupStderrLogging: mock(() => {}),
    toEnvKey: (prefix, key) => `${prefix}_${key.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`,
    performInitialHealthCheck: mock(async () => {}),
  }
  return { ctx, getOrStartMock }
}

// process.env that the SUT reads — set per test and always restored.
const ENV_KEYS = [
  'MONGODB_URI',
  'MCA_MONGODB_URI',
  'MONGODB_DATABASE',
  'MONGODB_DB_NAME',
  'STATIC_BASE_URL',
  // buildExecutionConfig spreads process.env into the child environment, and
  // spawn-impl may SET these keys on it. When the suite runs INSIDE an MCA
  // container (e.g. an agent going through a host-exec MCA), the inherited MCA_* env leaks into
  // the "no connectionManager → undefined" assertion and fails it. Wipe them
  // per-test so the suite is hermetic anywhere it runs.
  'MCA_WS_URL',
  'MCA_WS_SECRET',
  'MCA_BACKEND_URL',
  'MCA_CALLBACK_URL',
  'MCA_APP_ID',
  // buildExecutionConfig now GENERATES these per-spawn for stdio MCAs (401
  // storm fix) — wipe inherited values so assertions are hermetic.
  'MCA_CALLBACK_TOKEN',
  'MCA_WORKSPACE_ID',
  'MCA_VOLUME_MOUNT_PATH',
] as const
const envBackup: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const k of ENV_KEYS) {
    envBackup[k] = process.env[k]
    delete process.env[k]
  }
  // Spawn requires an explicit Mongo target (MONGO-REQ-1). Tests that cover a
  // missing value delete these again.
  process.env.MONGODB_URI = 'mongodb://localhost:27017'
  process.env.MONGODB_DATABASE = 'teros'
  listToolsMock.mockReset()
  listToolsMock.mockImplementation(async () => ({ tools: [] }))
  healthCheckMock.mockReset()
  healthCheckMock.mockImplementation(async () => ({ status: 'ready', authRevision: MCA_AUTH_REVISION }))
  httpClientInstances.length = 0
  httpClientSigningSecrets.length = 0
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envBackup[k] === undefined) delete process.env[k]
    else process.env[k] = envBackup[k]
  }
})

// ===========================================================================
// buildExecutionConfig
// ===========================================================================

describe('buildExecutionConfig', () => {
  it('command/args del manifest y cwd = base + execution.cwd (o base si falta)', async () => {
    const { ctx } = makeCtx()
    const cfg = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(cfg.command).toBe('bun')
    expect(cfg.args).toEqual(['index.ts'])
    expect(cfg.cwd).toBe('/srv/teros/mcas/mca.teros.bash')

    const sinCwd = await buildExecutionConfig(ctx, makeApp(), makeMca({ execution: { command: 'node', args: [] } }))
    expect(sinCwd.cwd).toBe('/srv/teros/mcas')
  })

  it('env base de identidad del app + MCA_WORKSPACE_PATH resuelta del volumen', async () => {
    const { ctx } = makeCtx()
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(environment.MCA_APP_ID).toBe(APP_ID)
    expect(environment.MCA_APP_NAME).toBe('bash')
    expect(environment.MCA_MCP_ID).toBe('mca.teros.bash')
    expect(environment.MCA_CWD).toBe('/srv/teros/mcas/mca.teros.bash')
    expect(environment.MCA_OWNER_ID).toBe(WORKSPACE_ID)
    expect(environment.MCA_OWNER_TYPE).toBe('workspace')
    expect(environment.MCA_WORKSPACE_PATH).toBe('/srv/volumes/vol_work_1')
    expect(environment.MCA_VOLUME_MOUNT_PATH).toBeUndefined()
  })

  it('[WPATH-AC-2] stdio sets the host volume path for a user-owned app and drops a leaked mount variable', async () => {
    const { ctx } = makeCtx()
    process.env.MCA_VOLUME_MOUNT_PATH = '/tmp/leaked-mount'
    ;(ctx.mcaService as { workspaceService: { findPrivateWorkspace: (id: string) => Promise<{ workspaceId: string } | null> } }).workspaceService.findPrivateWorkspace =
      async () => ({ workspaceId: WORKSPACE_ID })
    const app = makeApp({ ownerId: 'user_alice', ownerType: 'user' as 'workspace' })
    const { environment } = await buildExecutionConfig(ctx, app, makeMca())
    expect(environment.MCA_WORKSPACE_PATH).toBe('/srv/volumes/vol_work_1')
    expect(environment.MCA_VOLUME_MOUNT_PATH).toBeUndefined()
    expect(environment.MCA_CWD).toBe('/srv/teros/mcas/mca.teros.bash')
  })

  it('[WPATH-AC-2] stdio refuses to start when the volume cannot be resolved', async () => {
    const { ctx } = makeCtx()
    ;(ctx.config.volumeService as { getVolume: () => Promise<null> }).getVolume = async () => null
    await expect(buildExecutionConfig(ctx, makeApp(), makeMca())).rejects.toThrow(/MCA_WORKSPACE_PATH/)
  })

  it('MCA_WS_URL/SECRET solo si hay connectionManager (stdio usa localhost)', async () => {
    const { ctx } = makeCtx()
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(environment.MCA_WS_URL).toBe(
      `ws://localhost:10001/mca?appId=${APP_ID}`,
    )
    expect(environment.MCA_WS_SECRET).toBe('ws-token-123')

    const { ctx: sinCm } = makeCtx({ withConnectionManager: false })
    const { environment: env2 } = await buildExecutionConfig(sinCm, makeApp(), makeMca())
    expect(env2.MCA_WS_URL).toBeUndefined()
    expect(env2.MCA_WS_SECRET).toBeUndefined()
  })

  it('[BURL-AC-2] MCA_BACKEND_URL comes from STATIC_BASE_URL, or this server port', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    process.env.STATIC_BASE_URL = 'https://be.teros.ai/static'
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(environment.MCA_BACKEND_URL).toBe('https://be.teros.ai')

    delete process.env.STATIC_BASE_URL
    const { environment: env2 } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(env2.MCA_BACKEND_URL).toBe('http://localhost:10001')
    expect(env2.MCA_BACKEND_URL).not.toContain('teros.ai')
    expect(env2.MCA_CALLBACK_URL).toBe(`http://localhost:10001/mca/callback/${APP_ID}`)

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const containerEnv = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(containerEnv.MCA_BACKEND_URL).toBe('http://localhost:10001')
    expect(containerEnv.MCA_BACKEND_URL).not.toContain('teros.ai')

    process.env.STATIC_BASE_URL = '/static'
    await expect(buildExecutionConfig(ctx, makeApp(), makeMca())).rejects.toThrow(/MCA_BACKEND_URL/)
  })

  it('SECRET_MCA_* con toEnvKey y sin claves null', async () => {
    const { ctx } = makeCtx({ secrets: { api_key: 'K1', 'weird-key': 'W', vacio: null, indef: undefined } })
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(environment.SECRET_MCA_API_KEY).toBe('K1')
    expect(environment.SECRET_MCA_WEIRD_KEY).toBe('W')
    expect('SECRET_MCA_VACIO' in environment).toBe(false)
    expect('SECRET_MCA_INDEF' in environment).toBe(false)
  })

  it('[MCAWS-AC-3] SECRET_USER_* comes from the secure store, not app.auth', async () => {
    const { ctx } = makeCtx({ userAuth: { access_token: 'fresh' } })
    const app = makeApp({ auth: { access_token: 'stale-legacy', extra_legacy: 'nope' } })
    const { environment } = await buildExecutionConfig(ctx, app, makeMca())
    expect(environment.SECRET_USER_ACCESS_TOKEN).toBe('fresh')
    expect(environment.SECRET_USER_EXTRA_LEGACY).toBeUndefined()
  })

  it('[MCAWS-AC-3] a secure-store error aborts spawn and does not use app.auth', async () => {
    const { ctx } = makeCtx({ authManagerThrows: true })
    const app = makeApp({ auth: { access_token: 'legacy' } })
    await expect(buildExecutionConfig(ctx, app, makeMca())).rejects.toThrow(
      /secure store: decrypt failed/,
    )
  })

  it('[MCAWS-AC-3] an empty secure store does not fall back to app.auth', async () => {
    const { ctx } = makeCtx({ userAuth: null })
    const app = makeApp({ auth: { access_token: 'legacy' } })
    const { environment } = await buildExecutionConfig(ctx, app, makeMca())
    expect(environment.SECRET_USER_ACCESS_TOKEN).toBeUndefined()
    expect(Object.keys(environment).some((key) => key.startsWith('SECRET_USER_'))).toBe(false)
  })

  it('[MCAWS-AC-3] a personal app does not read app.auth at spawn', async () => {
    const { ctx } = makeCtx({ userAuth: { access_token: 'workspace-level' } })
    const app = makeApp({ scope: 'personal', auth: { access_token: 'legacy' } })
    const { environment } = await buildExecutionConfig(ctx, app, makeMca())
    expect(environment.SECRET_USER_ACCESS_TOKEN).toBeUndefined()
    expect((ctx.mcaService as { authManager: { get: ReturnType<typeof mock> } }).authManager.get).not.toHaveBeenCalled()
  })

  it('antepone node_modules/.bin al PATH heredado (bare `tsx` resoluble bajo pm2 → tsx)', async () => {
    const { ctx } = makeCtx()
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    // The PATH inherited from process.env is still present at the end...
    expect(environment.PATH).toContain(process.env.PATH as string)
    // ...but with the backend and repo .bin prepended, so that a backend
    // launched directly (pm2 → tsx) resolves bare catalog commands like `tsx`.
    const segments = (environment.PATH as string).split(delimiter)
    expect(segments[0].endsWith(join('node_modules', '.bin'))).toBe(true)
    expect(segments[1].endsWith(join('node_modules', '.bin'))).toBe(true)
    // The inherited PATH starts right after the two prepended .bin entries.
    expect(environment.PATH).toBe(
      `${segments[0]}${delimiter}${segments[1]}${delimiter}${process.env.PATH}`,
    )
  })

  // ── 401 storm fix (2026-09-20..24): stdio MCAs need a callback token ──────
  // Before the fix, buildExecutionConfig never set MCA_CALLBACK_TOKEN, so the
  // SDK sent no Authorization header and authenticateCallback rejected every
  // MCA→backend callback with 401 (the stdio MCA of the time, 111 failures).
  it('genera un MCA_CALLBACK_TOKEN de 64 hex y lo registra en containerManager bajo appId', async () => {
    const { ctx } = makeCtx()
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())

    expect(environment.MCA_CALLBACK_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    // Registered under the appId — the key authenticateCallback tries first
    // (mirrors per-app container mode), with the mcaId for identity resolution.
    // biome-ignore lint/suspicious/noExplicitAny: boundary fake
    const cm = ctx.containerManager as any
    expect(cm.registerCallbackToken).toHaveBeenCalledTimes(1)
    expect(cm.registerCallbackToken).toHaveBeenCalledWith(
      APP_ID,
      environment.MCA_CALLBACK_TOKEN,
      'mca.teros.bash',
    )
  })

  it('cada spawn genera un token DISTINTO (token fresco tras restart/respawn — nunca stale)', async () => {
    const { ctx } = makeCtx()
    const { environment: env1 } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    const { environment: env2 } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(env1.MCA_CALLBACK_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    expect(env2.MCA_CALLBACK_TOKEN).toMatch(/^[0-9a-f]{64}$/)
    expect(env1.MCA_CALLBACK_TOKEN).not.toBe(env2.MCA_CALLBACK_TOKEN)
  })

  it('[MCAWS-AC-2] MCA_WORKSPACE_ID is the workspace, for stdio spawn', async () => {
    const { ctx } = makeCtx()
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    expect(environment.MCA_WORKSPACE_ID).toBe(WORKSPACE_ID)
  })

  it('[MCAWS-AC-2] a user-owned app uses the private workspace, not the user id', async () => {
    const { ctx } = makeCtx()
    ;(ctx.mcaService as { workspaceService: { findPrivateWorkspace: (id: string) => Promise<{ workspaceId: string } | null> } }).workspaceService.findPrivateWorkspace =
      async (ownerId: string) => (ownerId === 'user_alice' ? { workspaceId: 'work_private_alice' } : null)
    const app = makeApp({ ownerId: 'user_alice', ownerType: 'user' as 'workspace' })
    const volumeService = ctx.config.volumeService as {
      db: { collection: () => { findOne: (filter: { workspaceId: string }) => Promise<unknown> } }
      getVolume: (id: string) => Promise<{ hostPath: string } | null>
    }
    volumeService.db.collection = () => ({
      findOne: async (filter: { workspaceId: string }) =>
        filter.workspaceId === 'work_private_alice'
          ? { workspaceId: 'work_private_alice', volumeId: 'vol_private' }
          : null,
    })
    volumeService.getVolume = async (id: string) =>
      id === 'vol_private' ? { hostPath: '/srv/volumes/vol_private' } : null
    const { environment } = await buildExecutionConfig(ctx, app, makeMca())
    expect(environment.MCA_WORKSPACE_ID).toBe('work_private_alice')
    expect(environment.MCA_WORKSPACE_PATH).toBe('/srv/volumes/vol_private')
  })

  it('[MCAWS-AC-2] a user with no private workspace fails spawn and names MCA_WORKSPACE_ID', async () => {
    const { ctx } = makeCtx()
    ;(ctx.mcaService as { workspaceService: { findPrivateWorkspace: () => Promise<null> } }).workspaceService.findPrivateWorkspace =
      async () => null
    const app = makeApp({ ownerId: 'user_alice', ownerType: 'user' as 'workspace' })
    await expect(buildExecutionConfig(ctx, app, makeMca())).rejects.toThrow(/MCA_WORKSPACE_ID/)
  })

  it('spawn sin registerCallbackToken disponible NO rompe (degrada con warn, token igualmente inyectado)', async () => {
    const { ctx } = makeCtx()
    // biome-ignore lint/suspicious/noExplicitAny: fake without the new method
    ;(ctx.containerManager as any).registerCallbackToken = undefined
    const { environment } = await buildExecutionConfig(ctx, makeApp(), makeMca())
    // The token is injected either way — the MCA will send it; if the manager does not register,
    // the callbacks 401 (previous failure mode, never worse) but the spawn lives.
    expect(environment.MCA_CALLBACK_TOKEN).toMatch(/^[0-9a-f]{64}$/)
  })
})

// ===========================================================================
// spawnContainer
// ===========================================================================

describe('spawnContainer', () => {
  it('refuses a runtime that predates the current MCA auth protocol, with a cause the user can act on, and stops it', async () => {
    const { ctx } = makeCtx()
    healthCheckMock.mockImplementation(async () => ({ status: 'ready' }))

    await expect(spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)).rejects.toThrow(
      /MCA runtime .*older than this backend.*pull the MCA runtime images/,
    )
    expect(ctx.mcas.get(APP_ID)?.status).toBe('error')
    expect(listToolsMock).not.toHaveBeenCalled()
    expect((ctx.containerManager as unknown as { stop: ReturnType<typeof mock> }).stop).toHaveBeenCalledWith('mca.teros.bash')
  })

  it('accepts a runtime that speaks the current MCA auth protocol', async () => {
    const { ctx } = makeCtx()
    const managed = await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)
    expect(managed.status).toBe('ready')
    expect(healthCheckMock).toHaveBeenCalledTimes(1)
  })

  it('arranque OK resetea restartCount a 0 (un MCA que se recupera tras fallos) — TER-559', async () => {
    const { ctx } = makeCtx()
    listToolsMock.mockImplementation(async () => ({ tools: [] }))

    // It arrives with restartCount=2 (2 previous retries); on a successful start it must be cleared.
    // Otherwise a future failure would take it to the cap (maxRestarts) too early.
    const managed = await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 2)

    expect(managed.status).toBe('ready')
    expect(managed.restartCount).toBe(0)
  })

  it('happy: placeholder starting → ready; environment y client registrados', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    listToolsMock.mockImplementation(async () => ({
      tools: [
        { name: 'read_email', description: 'Lee', parameters: { properties: { id: { type: 'string' } }, required: ['id'] } },
        { name: '_health_check', description: 'interna' },
      ],
    }))

    const managed = await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    expect(ctx.mcas.get(APP_ID)).toBe(managed)
    expect(managed.status).toBe('ready')
    expect(managed.containerKey).toBe('mca.teros.bash') // shared por defecto
    expect(ctx.httpClients.has(APP_ID)).toBe(true)
    expect(httpClientInstances).toEqual([{ baseUrl: 'http://localhost:4000' }])

    // Discovery: kebab + app name prefix; internal _ kept out of tools but in the mapping
    expect(managed.tools.map((t) => t.name)).toEqual(['bash_read-email'])
    expect(managed.tools[0].input_schema).toEqual({
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    })
    expect(managed.toolNameMapping.get('bash_read-email')).toBe('read_email')
    expect(managed.toolNameMapping.get('bash_-health-check')).toBe('_health_check')

    const [mcaIdArg, optionsArg] = getOrStartMock.mock.calls[0]
    expect(mcaIdArg).toBe('mca.teros.bash')
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (optionsArg as any).environment
    expect(env.MCA_APP_NAME).toBe('bash')
    expect(env.MCA_MCP_ID).toBe('mca.teros.bash')
    expect(env.MCA_OWNER_ID).toBe(WORKSPACE_ID)
    expect(env.MCA_OWNER_TYPE).toBe('workspace')
    expect(env.MCA_WORKSPACE_ID).toBe(WORKSPACE_ID)
    expect(env.MCA_WS_URL).toBe(`ws://host.docker.internal:10001/mca?appId=${APP_ID}`)
    expect(env.MCA_WS_SECRET).toBe('ws-token-123')
    expect(env.MCA_BACKEND_URL).toBe('http://localhost:10001')
  })

  it('[MCAKEY-AC-2] the HTTP client signs with the request signing secret, not the callback token', async () => {
    const { ctx } = makeCtx()
    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)
    expect(httpClientSigningSecrets).toEqual(['test-request-signing-secret'])
    // biome-ignore lint/suspicious/noExplicitAny: fake manager
    const manager = ctx.containerManager as any
    expect(manager.getRequestSigningSecret).toHaveBeenCalledWith('mca.teros.bash')
  })

  it('[MCAWS-AC-2] HTTP spawn does not start the container when no workspace can be determined', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    ;(ctx.mcaService as { workspaceService: { findPrivateWorkspace: () => Promise<null> } }).workspaceService.findPrivateWorkspace =
      async () => null
    const app = makeApp({ ownerId: 'user_alice', ownerType: 'user' as 'workspace' })
    await expect(spawnContainer(ctx, APP_ID, app, makeMca(), 0)).rejects.toThrow(/MCA_WORKSPACE_ID/)
    expect(getOrStartMock).not.toHaveBeenCalled()
    expect(ctx.mcas.get(APP_ID)?.status).toBe('error')
  })

  it('MONGODB_URI reescribe localhost → containerMongoHost (service DNS alcanzable desde el contenedor)', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    process.env.MONGODB_URI = 'mongodb://localhost:27017'
    process.env.MONGODB_DATABASE = 'teros'

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    // containerMongoHost === 'mongodb' in the harness (makeCtx): the Mongo host is the
    // compose service DNS, NOT the backend host (host.docker.internal), because Mongo
    // is published on the host loopback and rejects the bridge gateway.
    expect(env.MONGODB_URI).toBe('mongodb://mongodb:27017')
    expect(env.MONGODB_DATABASE).toBe('teros')
    // The DB name is injected under BOTH env names the MCAs read.
    expect(env.MONGODB_DB_NAME).toBe('teros')
  })

  it('[MONGO-AC-2] container spawn does not invent a Mongo URI or database name', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    delete process.env.MONGODB_URI
    delete process.env.MONGODB_DATABASE
    delete process.env.MONGODB_DB_NAME
    delete process.env.MCA_MONGODB_URI

    await expect(spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)).rejects.toThrow(/MONGODB_URI/)
    expect(getOrStartMock).not.toHaveBeenCalled()

    ;(ctx.config.secretsManager as { system: (name: string) => unknown }).system = () => {
      throw new Error('database.json: Unexpected token')
    }
    await expect(spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)).rejects.toThrow(
      /Could not read the Mongo secret: database.json: Unexpected token/,
    )

    ;(ctx.config.secretsManager as { system: (name: string) => unknown }).system = () => ({
      uri: 'mongodb://mongo.internal:27017',
      database: 'appdb',
    })
    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(env.MONGODB_URI).toBe('mongodb://mongo.internal:27017')
    expect(env.MONGODB_DATABASE).toBe('appdb')
    expect(env.MONGODB_DB_NAME).toBe('appdb')
  })

  it('la reescritura toca SOLO el host del authority — credenciales, path y authSource intactos', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    // 'localhost' appears in the password, db-name and authSource: a global replace
    // over the whole URI would corrupt them (broken auth / different DB).
    process.env.MONGODB_URI =
      'mongodb://svc:localhost-pw@localhost:27017,127.0.0.1:27018/localhost_meta?authSource=localhost'
    process.env.MONGODB_DATABASE = 'teros'

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(env.MONGODB_URI).toBe(
      'mongodb://svc:localhost-pw@mongodb:27017,mongodb:27018/localhost_meta?authSource=localhost',
    )
  })

  it('NO reescribe un MONGODB_URI que ya apunta a un service name (compose/k8s)', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    process.env.MONGODB_URI = 'mongodb://mongodb:27017'
    process.env.MONGODB_DATABASE = 'teros'

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    // No 'localhost' to rewrite → it is injected as is.
    expect(env.MONGODB_URI).toBe('mongodb://mongodb:27017')
  })

  it('MCA_MONGODB_URI (override de ejecución remota) se usa VERBATIM, sin reescritura', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    // The backend points to localhost, but the remote execution machine reaches
    // Mongo over its private network — the override must be passed as is, without touching the host.
    process.env.MONGODB_URI = 'mongodb://localhost:27017'
    process.env.MCA_MONGODB_URI = 'mongodb://mongo.private.svc:27017/teros'
    process.env.MONGODB_DATABASE = 'teros'

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(env.MONGODB_URI).toBe('mongodb://mongo.private.svc:27017/teros')
  })

  it('reescribe el loopback IPv6 [::1] (el replace de substring anterior lo dejaba pasar)', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    process.env.MONGODB_URI = 'mongodb://[::1]:27017/teros'
    process.env.MONGODB_DATABASE = 'teros'

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    // [::1] resolves to the container's own loopback → it must be rewritten to the reachable host.
    expect(env.MONGODB_URI).toBe('mongodb://mongodb:27017/teros')
  })

  it('NO corrompe un hostname que solo CONTIENE "localhost" como substring', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    // Match por host completo, no por substring: 'localhost.corp.net' NO es loopback.
    process.env.MONGODB_URI = 'mongodb://localhost.corp.net:27017/teros'
    process.env.MONGODB_DATABASE = 'teros'

    await spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(env.MONGODB_URI).toBe('mongodb://localhost.corp.net:27017/teros')
  })

  it('systemEnvironment interpola ${SECRET_MCA_*} de secrets y $VAR de process.env; inexistente → ""', async () => {
    const { ctx, getOrStartMock } = makeCtx({ secrets: { waha_api_key: 'SECRETO' } })
    process.env.STATIC_BASE_URL = 'https://be.teros.ai/static'

    await spawnContainer(
      ctx,
      APP_ID,
      makeApp(),
      makeMca({
        runtime: {
          transport: 'http',
          systemEnvironment: {
            WAHA_API_KEY: '${SECRET_MCA_WAHA_API_KEY}',
            BASE: '$STATIC_BASE_URL',
            MISSING: '${NO_EXISTE_XYZ}',
            MIXTO: 'pre-${SECRET_MCA_WAHA_API_KEY}-post',
          },
        },
      }),
      0,
    )

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(env.WAHA_API_KEY).toBe('SECRETO')
    expect(env.BASE).toBe('https://be.teros.ai/static')
    expect(env.MISSING).toBe('')
    expect(env.MIXTO).toBe('pre-SECRETO-post')
  })

  // mca.whatsapp is private-only (publish.allowlist): the public tree has no manifest to read.
  const whatsappManifestPath = resolve(__dirname, '../../../../mcas/mca.whatsapp/manifest.json')
  it.skipIf(!existsSync(whatsappManifestPath))('mca.whatsapp/manifest.json (real, post-WS2-saneo) resuelve WAHA_API_KEY + proxy Bright Data desde .secrets/mcas/mca.whatsapp/credentials.json — regression WS2/TER-719', async () => {
    // Reads the REAL manifest from the tree, not a synthetic fixture: if someone renames
    // a systemEnvironment key without touching the matching .example.json, this breaks.
    const realManifest = JSON.parse(readFileSync(whatsappManifestPath, 'utf-8'))
    // biome-ignore lint/suspicious/noTemplateCurlyInString: asserts the manifest's LITERAL placeholder, not an interpolation
    expect(realManifest.runtime.systemEnvironment.WAHA_API_KEY).toBe('${SECRET_MCA_WAHA_API_KEY}')

    // realManifest.runtime.appDataMount === true → spawnContainer does mkdirSync
    // for real under the workspace volume; it needs a truly writable hostPath.
    const tmp = mkdtempSync(join(tmpdir(), 'ws2-whatsapp-'))
    try {
      const { ctx, getOrStartMock } = makeCtx({
        workspaceVolumeHostPath: tmp,
        secrets: {
          WAHA_API_KEY: 'fake-waha-key',
          WHATSAPP_PROXY_SERVER_USERNAME: 'brd-customer-fake-zone-fake',
          WHATSAPP_PROXY_SERVER_PASSWORD: 'fake-proxy-pw',
        },
      })

      await spawnContainer(
        ctx,
        APP_ID,
        makeApp({ mcaId: 'mca.whatsapp', name: 'whatsapp' }),
        makeMca({ mcaId: 'mca.whatsapp', runtime: realManifest.runtime }),
        0,
      )

      // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
      const env = (getOrStartMock.mock.calls[0][1] as any).environment
      expect(env.WAHA_API_KEY).toBe('fake-waha-key')
      expect(env.WHATSAPP_PROXY_SERVER_PASSWORD).toBe('fake-proxy-pw')
      // Without the -session-${MCA_APP_ID} suffix: the Bright Data zone is res_static and rejects
      // the username with a suffix (407) — commit 15e4b48c9. The username passes as is.
      expect(env.WHATSAPP_PROXY_SERVER_USERNAME).toBe('brd-customer-fake-zone-fake')
      // Non-secret manifest config intact.
      expect(env.WHATSAPP_DEFAULT_ENGINE).toBe('GOWS')
      expect(env.WAHA_LOCAL_STORE_BASE_DIR).toBe('/app-data')
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('dockerNetworks por tier de acceso: MCA interno → workspace+internal, egress → workspace+egress, no listado → solo workspace', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    await spawnContainer(ctx, APP_ID, makeApp({ mcaId: 'mca.teros.feedback' }), makeMca({ mcaId: 'mca.teros.feedback' }), 0)
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const opts1 = (getOrStartMock.mock.calls[0][1] as any)
    expect(opts1.dockerNetworks).toEqual(expect.arrayContaining(['teros_teros-network']))
    expect(opts1.dockerNetworks[0]).toMatch(/^teros_ws_/) // workspace network is first

    // The bash fixture declares network egress, the same as its manifest.
    const { ctx: ctx2, getOrStartMock: g2 } = makeCtx()
    await spawnContainer(ctx2, APP_ID, makeApp(), makeMca(), 0)
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const opts2 = (g2.mock.calls[0][1] as any)
    expect(opts2.dockerNetworks).toEqual(expect.arrayContaining(['teros_egress']))
    expect(opts2.dockerNetworks[0]).toMatch(/^teros_ws_/) // workspace network is first

    // An MCA that is in no list → workspace network only.
    const { ctx: ctx3, getOrStartMock: g3 } = makeCtx()
    await spawnContainer(ctx3, APP_ID, makeApp({ mcaId: 'mca.slack' }), makeMca({ mcaId: 'mca.slack' }), 0)
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const opts3 = (g3.mock.calls[0][1] as any)
    expect(opts3.dockerNetworks).toHaveLength(1)
    expect(opts3.dockerNetworks[0]).toMatch(/^teros_ws_/)
  })

  it('containerMode per-app → containerKey = appId y mode propagado', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    const managed = await spawnContainer(
      ctx, APP_ID, makeApp(), makeMca({ runtime: { transport: 'http', containerMode: 'per-app' } }), 0,
    )
    expect(managed.containerKey).toBe(APP_ID)
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    expect((getOrStartMock.mock.calls[0][1] as any).containerMode).toBe('per-app')
  })

  it('montaje workspace persistido se pasa solo si el manifest lo declara', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    // biome-ignore lint/suspicious/noExplicitAny: fixture with volumes
    const app = makeApp({ volumes: [{ volumeId: 'vol_work_1', mountPath: '/workspace' }] as any })

    await spawnContainer(
      ctx, APP_ID, app, makeMca({ runtime: { transport: 'http', workspaceMount: true } }), 0,
    )

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const options = (getOrStartMock.mock.calls[0][1] as any)
    expect(options.volumes).toEqual([
      { hostPath: '/srv/volumes/vol_work_1', containerPath: '/workspace', readOnly: false },
    ])
    expect(options.environment.MCA_WORKSPACE_PATH).toBe('/workspace')
  })

  it('[WPATH-AC-3] mca.teros.browser (real manifest) gets /workspace and MCA_WORKSPACE_PATH', async () => {
    const browserManifest = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../mcas/mca.teros.browser/manifest.json'), 'utf-8'),
    )
    const base = mkdtempSync(join(tmpdir(), 'wpath-browser-'))
    const tmp = join(base, 'vol_work_1')
    mkdirSync(tmp)
    try {
      const { ctx, getOrStartMock } = makeCtx({ workspaceVolumeHostPath: tmp })
      await spawnContainer(
        ctx,
        APP_ID,
        makeApp({ mcaId: 'mca.teros.browser', name: 'browser' }),
        makeMca({ mcaId: 'mca.teros.browser', runtime: browserManifest.runtime }),
        0,
      )
      // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
      const options = getOrStartMock.mock.calls[0][1] as any
      expect(options.volumes).toContainEqual({ hostPath: tmp, containerPath: '/workspace', readOnly: false })
      expect(options.environment.MCA_WORKSPACE_PATH).toBe('/workspace')
      expect(options.volumes).toContainEqual({
        hostPath: join(dirname(tmp), '.teros-empty'),
        containerPath: '/workspace/.apps',
        readOnly: true,
      })
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('[WPATH-AC-5] the .apps mask refuses to start when its empty source is not empty', async () => {
    const base = mkdtempSync(join(tmpdir(), 'wpath-mask-'))
    try {
      const volume = join(base, 'vol_work_1')
      mkdirSync(join(base, '.teros-empty', 'leak'), { recursive: true })
      mkdirSync(volume)
      const { ctx, getOrStartMock } = makeCtx({ workspaceVolumeHostPath: volume })
      await expect(
        spawnContainer(
          ctx, APP_ID, makeApp(),
          makeMca({ runtime: { transport: 'http', workspaceMount: true, workspaceHideAppData: true } }), 0,
        ),
      ).rejects.toThrow(/not empty/)
      expect(getOrStartMock).not.toHaveBeenCalled()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('[WPATH-AC-2] a container that needs a workspace does not start without the mount', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    ;(ctx.config.volumeService as { getVolume: () => Promise<null> }).getVolume = async () => null
    await expect(
      spawnContainer(ctx, APP_ID, makeApp(), makeMca({ runtime: { transport: 'http', workspaceMount: true } }), 0),
    ).rejects.toThrow(/MCA_WORKSPACE_PATH/)
    expect(getOrStartMock).not.toHaveBeenCalled()
  })

  it('ignora mounts workspace heredados cuando el manifest no requiere acceso local', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    // biome-ignore lint/suspicious/noExplicitAny: fixture with legacy volumes
    const app = makeApp({ volumes: [{ volumeId: 'vol_work_1', mountPath: '/workspace' }] as any })

    await spawnContainer(ctx, APP_ID, app, makeMca(), 0)

    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    expect((getOrStartMock.mock.calls[0][1] as any).volumes).toEqual([])
  })

  it('getOrStart falla → managed queda error con lastError y se propaga', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    getOrStartMock.mockImplementation(async () => {
      throw new Error('no ports')
    })

    await expect(spawnContainer(ctx, APP_ID, makeApp(), makeMca(), 2)).rejects.toThrow('no ports')

    const managed = ctx.mcas.get(APP_ID)
    expect(managed?.status).toBe('error')
    expect(managed?.lastError).toBe('no ports')
    expect(managed?.restartCount).toBe(2)
  })

  it('appDataMount monta /app-data persistente bajo el volumen del workspace', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ter471-'))
    try {
      const { ctx, getOrStartMock } = makeCtx({ workspaceVolumeHostPath: tmp })
      await spawnContainer(
        ctx, APP_ID, makeApp({ name: 'whatsapp' }),
        makeMca({ runtime: { transport: 'http', appDataMount: true } }), 0,
      )
      // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
      const volumes = (getOrStartMock.mock.calls[0][1] as any).volumes
      expect(volumes).toContainEqual({
        hostPath: `${tmp}/.apps/whatsapp`,
        containerPath: '/app-data',
        readOnly: false,
      })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('systemVolumes del manifest (p.ej. docker socket) se añaden a los mounts', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    await spawnContainer(
      ctx, APP_ID, makeApp(),
      makeMca({
        runtime: {
          transport: 'http',
          systemVolumes: [{ hostPath: '/var/run/docker.sock', containerPath: '/var/run/docker.sock', readOnly: true }],
        },
      }),
      0,
    )
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    expect((getOrStartMock.mock.calls[0][1] as any).volumes).toContainEqual({
      hostPath: '/var/run/docker.sock',
      containerPath: '/var/run/docker.sock',
      readOnly: true,
    })
  })

  it('systemVolume SIN readOnly declarado defaultea a RW (gap S14)', async () => {
    const { ctx, getOrStartMock } = makeCtx()
    await spawnContainer(
      ctx, APP_ID, makeApp(),
      makeMca({
        runtime: {
          transport: 'http',
          systemVolumes: [{ hostPath: '/srv/shared', containerPath: '/shared' }],
        },
      }),
      0,
    )
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    expect((getOrStartMock.mock.calls[0][1] as any).volumes).toContainEqual({
      hostPath: '/srv/shared',
      containerPath: '/shared',
      readOnly: false,
    })
  })

  it('injecta SECRET_MCA_* en environment del contenedor HTTP (regression TER-xxx)', async () => {
    const { ctx, getOrStartMock } = makeCtx({
      secrets: { api_key: 'K1', feedback_api_token: 'FB_TOK', vacio: null },
    })
    await spawnContainer(
      ctx,
      APP_ID,
      makeApp({ mcaId: 'mca.teros.feedback' }),
      makeMca({ mcaId: 'mca.teros.feedback' }),
      0,
    )
    // biome-ignore lint/suspicious/noExplicitAny: shape verified by the asserts
    const env = (getOrStartMock.mock.calls[0][1] as any).environment
    expect(env.SECRET_MCA_API_KEY).toBe('K1')
    expect(env.SECRET_MCA_FEEDBACK_API_TOKEN).toBe('FB_TOK')
    expect('SECRET_MCA_VACIO' in env).toBe(false)
  })
})
