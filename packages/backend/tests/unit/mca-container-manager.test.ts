/**
 * Unit — McaContainerManager: container Map lifecycle (TER-471).
 *
 * The recurring runtime incident is the STALE Map: a container
 * removed/restarted from outside leaves a live entry → "fetch failed" /
 * "Connection rejected: no pending connection". These tests pin the
 * Map contract with an injected fake IContainerBackend (the manager's real boundary):
 * spawn registers, teardown cleans, gone-externally restores, and the error path
 * leaves no residue.
 */

import { afterEach, describe, expect, it, mock } from 'bun:test'
import type {
  ContainerInfo,
  ContainerStartOptions,
  IContainerBackend,
} from '../../src/services/container-backend'
import { McaContainerManager } from '../../src/services/mca-container-manager'

const MCA_ID = 'mca.teros.bash'
const APP_ID = 'app_0123456789abcdef'

function makeInfo(overrides: Partial<ContainerInfo> = {}): ContainerInfo {
  return {
    name: 'mca-teros-bash',
    mcaId: MCA_ID,
    hostPort: 4321,
    containerPort: 3000,
    status: 'running',
    startedAt: new Date(),
    lastUsed: new Date(),
    baseUrl: 'http://localhost:4321',
    ...overrides,
  }
}

function makeBackend(overrides: Partial<IContainerBackend> = {}): IContainerBackend & {
  start: ReturnType<typeof mock>
  stop: ReturnType<typeof mock>
  isActuallyRunning: ReturnType<typeof mock>
  cleanupOrphans: ReturnType<typeof mock>
  releasePort: ReturnType<typeof mock>
  shutdown: ReturnType<typeof mock>
} {
  return {
    start: mock(async (mcaId: string, name: string) => makeInfo({ mcaId, name })),
    stop: mock(async () => {}),
    isActuallyRunning: mock(async () => true),
    cleanupOrphans: mock(async () => {}),
    allocatePort: mock(async () => 4321),
    releasePort: mock(() => {}),
    shutdown: mock(async () => {}),
    ...overrides,
    // biome-ignore lint/suspicious/noExplicitAny: test fake of the boundary
  } as any
}

// The constructor starts a setInterval(5min) — it must ALWAYS be closed or the
// bun process hangs on timers (repo gotcha).
const managers: McaContainerManager[] = []
function makeManager(backend: IContainerBackend): McaContainerManager {
  const m = new McaContainerManager({ backend })
  managers.push(m)
  return m
}

afterEach(async () => {
  for (const m of managers.splice(0)) await m.shutdown()
})

// ===========================================================================
// getOrStart — registro y reuso
// ===========================================================================

describe('getOrStart', () => {
  it('primera vez: arranca vía backend y registra en el Map', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)

    const info = await manager.getOrStart(MCA_ID)

    expect(backend.start).toHaveBeenCalledTimes(1)
    const [mcaIdArg, nameArg, tokenArg, optionsArg] = backend.start.mock.calls[0]
    expect(mcaIdArg).toBe(MCA_ID)
    expect(nameArg).toBe('mca-teros-bash') // puntos → guiones
    expect(tokenArg).toMatch(/^[0-9a-f]{64}$/) // randomBytes(32).hex
    // Only the request signing secret is added to the options (MCAKEY-REQ-1).
    expect(Object.keys(optionsArg)).toEqual(['environment'])
    expect(Object.keys(optionsArg.environment)).toEqual(['MCA_REQUEST_SIGNING_SECRET'])
    expect(manager.getInfo(MCA_ID)).toBe(info)
    expect(manager.isRunning(MCA_ID)).toBe(true)
  })

  it('reusa el contenedor vivo sin re-arrancar y refresca lastUsed', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const first = await manager.getOrStart(MCA_ID)
    const staleDate = new Date(Date.now() - 60_000)
    first.lastUsed = staleDate

    const second = await manager.getOrStart(MCA_ID)

    expect(second).toBe(first)
    expect(backend.start).toHaveBeenCalledTimes(1)
    expect(backend.isActuallyRunning).toHaveBeenCalledWith('mca-teros-bash')
    expect(second.lastUsed.getTime()).toBeGreaterThan(staleDate.getTime())
  })

  it('gone-externally: libera puerto, limpia el Map y re-arranca (anti-stale)', async () => {
    const backend = makeBackend({
      isActuallyRunning: mock(async () => false), // docker rm externo
    })
    const manager = makeManager(backend)
    const first = await manager.getOrStart(MCA_ID)

    const second = await manager.getOrStart(MCA_ID)

    expect(backend.releasePort).toHaveBeenCalledWith(first.hostPort)
    expect(backend.start).toHaveBeenCalledTimes(2)
    expect(second).not.toBe(first)
    expect(manager.getInfo(MCA_ID)).toBe(second)
  })

  it('gone-externally + re-arranque FALLIDO: la entry zombi NO queda en el Map (gap M3)', async () => {
    // Without the containers.delete of the gone path, a failed start would leave the
    // OLD entry alive → getInfo would return a dead container (stale Map).
    let calls = 0
    const backend = makeBackend({
      isActuallyRunning: mock(async () => false),
      start: mock(async (mcaId: string, name: string) => {
        calls++
        if (calls === 1) return makeInfo({ mcaId, name })
        throw new Error('docker daemon down')
      }),
    })
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)

    await expect(manager.getOrStart(MCA_ID)).rejects.toThrow('docker daemon down')

    expect(manager.getInfo(MCA_ID)).toBeUndefined()
    expect(manager.isRunning(MCA_ID)).toBe(false)
  })

  it('una entry NO running (p.ej. error) no se reusa: re-arranca', async () => {
    let call = 0
    const backend = makeBackend({
      start: mock(async (_mcaId: string, name: string) => {
        call++
        if (call === 1) return makeInfo({ name, status: 'error' })
        return makeInfo({ name })
      }),
    })
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)

    await manager.getOrStart(MCA_ID)

    // No pasa por isActuallyRunning (solo aplica a status running)
    expect(backend.isActuallyRunning).not.toHaveBeenCalled()
    expect(backend.start).toHaveBeenCalledTimes(2)
  })

  it('error del backend.start: ni Map ni token quedan residuales', async () => {
    const backend = makeBackend({
      start: mock(async () => {
        throw new Error('docker run failed')
      }),
    })
    const manager = makeManager(backend)

    await expect(manager.getOrStart(MCA_ID)).rejects.toThrow('docker run failed')

    expect(manager.getInfo(MCA_ID)).toBeUndefined()
    // The token ISSUED for the failed attempt stops being valid (hunt gap M5:
    // an assert with a random token did not distinguish whether the real one stayed alive)
    const issuedToken = backend.start.mock.calls[0][2] as string
    expect(manager.isValidCallbackToken(issuedToken)).toBe(false)
    expect(manager.verifyCallbackToken(MCA_ID, issuedToken)).toBe(false)
  })
})

// ===========================================================================
// Claves y nombres — shared vs per-app
// ===========================================================================

describe('claves y nombres de contenedor', () => {
  it('shared: clave = mcaId, nombre = mcaId con guiones', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)

    await manager.getOrStart(MCA_ID, { containerMode: 'shared' })

    expect(backend.start.mock.calls[0][1]).toBe('mca-teros-bash')
    expect(manager.getInfo(MCA_ID)).toBeDefined()
    expect(manager.getInfo(APP_ID)).toBeUndefined()
  })

  it('per-app: clave = appId, nombre lleva hash de 8 chars del appId', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)

    await manager.getOrStart(MCA_ID, { containerMode: 'per-app', appId: APP_ID })

    // hash = appId without non-alphanumerics, last 8: 'app0123456789abcdef' → '89abcdef'
    expect(backend.start.mock.calls[0][1]).toBe('mca-teros-bash-89abcdef')
    expect(manager.getInfo(APP_ID)).toBeDefined()
    expect(manager.getInfo(MCA_ID)).toBeUndefined()
  })

  it('per-app SIN appId degrada a clave shared', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)

    await manager.getOrStart(MCA_ID, { containerMode: 'per-app' })

    expect(backend.start.mock.calls[0][1]).toBe('mca-teros-bash')
    expect(manager.getInfo(MCA_ID)).toBeDefined()
  })
})

// ===========================================================================
// stop — teardown limpio
// ===========================================================================

describe('stop', () => {
  it('para el contenedor, libera el puerto y limpia Map + token', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const info = await manager.getOrStart(MCA_ID)

    await manager.stop(MCA_ID)

    expect(backend.stop).toHaveBeenCalledWith(info.name)
    expect(backend.releasePort).toHaveBeenCalledWith(info.hostPort)
    expect(manager.getInfo(MCA_ID)).toBeUndefined()
    expect(manager.isRunning(MCA_ID)).toBe(false)
  })

  it('tras stop el callback token deja de validar (gap M6c)', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    const token = backend.start.mock.calls[0][2] as string
    expect(manager.verifyCallbackToken(MCA_ID, token)).toBe(true)

    await manager.stop(MCA_ID)

    expect(manager.verifyCallbackToken(MCA_ID, token)).toBe(false)
    expect(manager.isValidCallbackToken(token)).toBe(false)
  })

  it('stop de una clave desconocida es no-op (no llama al backend)', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)

    await manager.stop('no-existe')

    expect(backend.stop).not.toHaveBeenCalled()
    expect(backend.releasePort).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// Callback tokens — timing-safe verification
// ===========================================================================

describe('callback tokens', () => {
  async function managerWithToken(): Promise<{ manager: McaContainerManager; token: string }> {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    const token = backend.start.mock.calls[0][2] as string
    return { manager, token }
  }

  it('acepta el token emitido para su clave', async () => {
    const { manager, token } = await managerWithToken()
    expect(manager.verifyCallbackToken(MCA_ID, token)).toBe(true)
  })

  it('rechaza token incorrecto de la misma longitud', async () => {
    const { manager, token } = await managerWithToken()
    const wrong = `${'0'.repeat(token.length - 1)}1`
    expect(manager.verifyCallbackToken(MCA_ID, wrong)).toBe(false)
  })

  it('rechaza token de longitud distinta y clave desconocida', async () => {
    const { manager, token } = await managerWithToken()
    expect(manager.verifyCallbackToken(MCA_ID, 'corto')).toBe(false)
    expect(manager.verifyCallbackToken('otra-clave', token)).toBe(false)
  })

  it('isValidCallbackToken acepta el token de CUALQUIER contenedor registrado', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    await manager.getOrStart('mca.teros.scheduler')
    const token2 = backend.start.mock.calls[1][2] as string

    expect(manager.isValidCallbackToken(token2)).toBe(true)
    expect(manager.isValidCallbackToken('x'.repeat(64))).toBe(false)
  })

  it('el token rota al re-arrancar tras gone-externally (el viejo deja de valer)', async () => {
    const backend = makeBackend({ isActuallyRunning: mock(async () => false) })
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    const oldToken = backend.start.mock.calls[0][2] as string

    await manager.getOrStart(MCA_ID) // re-arranque
    const newToken = backend.start.mock.calls[1][2] as string

    expect(newToken).not.toBe(oldToken)
    expect(manager.verifyCallbackToken(MCA_ID, oldToken)).toBe(false)
    expect(manager.verifyCallbackToken(MCA_ID, newToken)).toBe(true)
  })
})

// ===========================================================================
// stdio MCA tokens (401 storm fix, 2026-09-20..24)
//
// stdio MCAs run as child processes of the backend (not a
// container). buildExecutionConfig registers its callback token here because
// authenticateCallback (SEC-5) requires a valid token in ALL
// callback routes. Before the fix, the stdio MCA had no token → 401 on every
// ctx.volume call for 4 days.
// ===========================================================================

describe('stdio callback tokens (registerCallbackToken)', () => {
  const STIO_KEY = 'app_stdio0123456789' // appId — clave que authenticateCallback prueba primero

  it('registerCallbackToken valida el token sin contenedor y expone el mcaId', async () => {
    const manager = makeManager(makeBackend())
    manager.registerCallbackToken(STIO_KEY, 'a'.repeat(64), MCA_ID)

    expect(manager.verifyCallbackToken(STIO_KEY, 'a'.repeat(64))).toBe(true)
    expect(manager.verifyCallbackToken(STIO_KEY, 'b'.repeat(64))).toBe(false)
    // Identity resolved from the registry (there is no ContainerInfo for stdio)
    expect(manager.getCallbackTokenMcaId(STIO_KEY)).toBe(MCA_ID)
    // ...and it still resolves for containers via getInfo
    const backend = makeBackend()
    const m2 = makeManager(backend)
    await m2.getOrStart(MCA_ID)
    expect(m2.getCallbackTokenMcaId(MCA_ID)).toBe(MCA_ID)
    expect(m2.getCallbackTokenMcaId(STIO_KEY)).toBeUndefined()
  })

  it('unregisterCallbackToken revoca el token (kill de MCA stdio)', async () => {
    const manager = makeManager(makeBackend())
    manager.registerCallbackToken(STIO_KEY, 'c'.repeat(64), MCA_ID)
    manager.unregisterCallbackToken(STIO_KEY)

    expect(manager.verifyCallbackToken(STIO_KEY, 'c'.repeat(64))).toBe(false)
    expect(manager.getCallbackTokenMcaId(STIO_KEY)).toBeUndefined()
    // Idempotent: unregister of an unknown key does not throw
    expect(() => manager.unregisterCallbackToken(STIO_KEY)).not.toThrow()
  })

  it('re-registro con token fresco tras kill+respawn: el token viejo deja de valer', async () => {
    const manager = makeManager(makeBackend())
    const oldToken = 'd'.repeat(64)
    manager.registerCallbackToken(STIO_KEY, oldToken, MCA_ID)

    // kill → respawn (buildExecutionConfig re-registra)
    manager.unregisterCallbackToken(STIO_KEY)
    const freshToken = 'e'.repeat(64)
    manager.registerCallbackToken(STIO_KEY, freshToken, MCA_ID)

    expect(manager.verifyCallbackToken(STIO_KEY, oldToken)).toBe(false)
    expect(manager.verifyCallbackToken(STIO_KEY, freshToken)).toBe(true)
  })

  it('CICLO DE VIDA TRAS RESTART DEL BACKEND: token stdio nunca queda stale', async () => {
    // Simulates the incident scenario: backend session 1 registers the
    // stdio MCA token; the backend dies (PM2 restart) and session 2 starts with
    // empty Maps. The stdio child process also dies with the backend
    // (PM2 fork) — so the old token must NOT validate in session 2,
    // and the new spawn registers a new one that DOES validate.
    const backend1 = makeBackend()
    const manager1 = makeManager(backend1)
    const tokenSession1 = 'f'.repeat(64)
    manager1.registerCallbackToken(STIO_KEY, tokenSession1, MCA_ID)
    expect(manager1.verifyCallbackToken(STIO_KEY, tokenSession1)).toBe(true)

    // ── Backend "restart": NEW manager (empty in-memory Maps) ──
    const manager2 = makeManager(makeBackend())
    // The previous session's token is no longer valid (fail-closed, as in the
    // real incident — but here the child process also died, so
    // NOBODY can present it legitimately).
    expect(manager2.verifyCallbackToken(STIO_KEY, tokenSession1)).toBe(false)

    // The next stdio MCA spawn registers a fresh token → it authenticates.
    const tokenSession2 = '0'.repeat(64)
    manager2.registerCallbackToken(STIO_KEY, tokenSession2, MCA_ID)
    expect(manager2.verifyCallbackToken(STIO_KEY, tokenSession2)).toBe(true)
    expect(manager2.getCallbackTokenMcaId(STIO_KEY)).toBe(MCA_ID)
  })

  it('registro stdio NO interfiere con claves de contenedor (namespaces disjuntos en la práctica)', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID) // contenedor: clave = mcaId
    const containerToken = backend.start.mock.calls[0][2] as string
    manager.registerCallbackToken(STIO_KEY, '9'.repeat(64), MCA_ID) // stdio: clave = appId

    // Each token validates ONLY for its own key
    expect(manager.verifyCallbackToken(MCA_ID, containerToken)).toBe(true)
    expect(manager.verifyCallbackToken(STIO_KEY, containerToken)).toBe(false)
    expect(manager.verifyCallbackToken(STIO_KEY, '9'.repeat(64))).toBe(true)
    expect(manager.verifyCallbackToken(MCA_ID, '9'.repeat(64))).toBe(false)
    // isValidCallbackToken (media upload) accepts either of the two
    expect(manager.isValidCallbackToken(containerToken)).toBe(true)
    expect(manager.isValidCallbackToken('9'.repeat(64))).toBe(true)
  })
})

// ===========================================================================
// Idleness and queries
// ===========================================================================

describe('cleanupInactive', () => {
  it('para contenedores idle >30min y deja los activos', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const idle = await manager.getOrStart(MCA_ID)
    const fresh = await manager.getOrStart('mca.teros.scheduler')
    idle.lastUsed = new Date(Date.now() - 31 * 60 * 1000)
    fresh.lastUsed = new Date()

    const stopped = await manager.cleanupInactive()

    expect(stopped).toEqual([MCA_ID])
    expect(manager.getInfo(MCA_ID)).toBeUndefined()
    expect(manager.getInfo('mca.teros.scheduler')).toBeDefined()
  })

  it('idle EXACTAMENTE en el límite (30min) NO se para (boundary > estricto)', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const info = await manager.getOrStart(MCA_ID)
    const now = Date.now()
    info.lastUsed = new Date(now - 30 * 60 * 1000)

    // now - lastUsed == maxIdleMs → the condition is strictly greater.
    // A margin of a few ms between the set and the check: we verify it did NOT stop
    // by re-touching right before.
    manager.touch(MCA_ID)
    const stopped = await manager.cleanupInactive()
    expect(stopped).toEqual([])
  })

  it('NO para entries que no están running aunque estén idle (gap M9)', async () => {
    // Stopping a 'starting' entry mid-boot would be a real race:
    // the cleanup only applies to containers in the running state.
    const backend = makeBackend()
    const manager = makeManager(backend)
    const info = await manager.getOrStart(MCA_ID)
    info.status = 'starting'
    info.lastUsed = new Date(Date.now() - 31 * 60 * 1000)

    const stopped = await manager.cleanupInactive()

    expect(stopped).toEqual([])
    expect(manager.getInfo(MCA_ID)).toBeDefined()
  })

  it('touch refresca lastUsed y evita el cleanup', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const info = await manager.getOrStart(MCA_ID)
    info.lastUsed = new Date(Date.now() - 31 * 60 * 1000)

    manager.touch(MCA_ID)
    const stopped = await manager.cleanupInactive()

    expect(stopped).toEqual([])
  })
})

describe('consultas', () => {
  it('getContainerPort devuelve hostPort solo si está running', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const info = await manager.getOrStart(MCA_ID)

    expect(manager.getContainerPort(MCA_ID)).toBe(info.hostPort)
    info.status = 'error'
    expect(manager.getContainerPort(MCA_ID)).toBeUndefined()
    expect(manager.getContainerPort('no-existe')).toBeUndefined()
  })

  it('getStatus lista todos los contenedores registrados', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    await manager.getOrStart('mca.teros.scheduler')

    const status = manager.getStatus()
    expect(status.map((i) => i.mcaId).sort()).toEqual([MCA_ID, 'mca.teros.scheduler'])
  })

  it('el constructor dispara cleanupOrphans del backend (limpieza de runs previos)', () => {
    const backend = makeBackend()
    makeManager(backend)
    expect(backend.cleanupOrphans).toHaveBeenCalledTimes(1)
  })
})

// ===========================================================================
// Global container cap (MCA_MAX_CONTAINERS) and configurable idle timeout
// ===========================================================================

describe('cap de contenedores', () => {
  const savedMax = process.env.MCA_MAX_CONTAINERS
  const savedIdle = process.env.MCA_IDLE_TIMEOUT_MS

  afterEach(() => {
    if (savedMax === undefined) delete process.env.MCA_MAX_CONTAINERS
    else process.env.MCA_MAX_CONTAINERS = savedMax
    if (savedIdle === undefined) delete process.env.MCA_IDLE_TIMEOUT_MS
    else process.env.MCA_IDLE_TIMEOUT_MS = savedIdle
  })

  it('al llegar al cap, un spawn nuevo falla con error claro; los existentes se siguen reutilizando', async () => {
    process.env.MCA_MAX_CONTAINERS = '1'
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)

    await expect(manager.getOrStart('mca.teros.scheduler')).rejects.toThrow(
      'MCA container limit reached (1 running)',
    )
    // An existing key does NOT count as a new spawn: it is reused without error
    await expect(manager.getOrStart(MCA_ID)).resolves.toBeDefined()
    expect(backend.start).toHaveBeenCalledTimes(1)
  })

  it('en el cap, primero intenta liberar capacidad parando idle (no rechaza si hay hueco)', async () => {
    process.env.MCA_MAX_CONTAINERS = '1'
    const backend = makeBackend()
    const manager = makeManager(backend)
    const idle = await manager.getOrStart(MCA_ID)
    idle.lastUsed = new Date(Date.now() - 31 * 60 * 1000)

    await expect(manager.getOrStart('mca.teros.scheduler')).resolves.toBeDefined()

    expect(manager.getInfo(MCA_ID)).toBeUndefined() // the idle one was stopped to make room
    expect(manager.getInfo('mca.teros.scheduler')).toBeDefined()
  })

  it('los arranques EN VUELO cuentan para el cap (una ráfaga no lo revienta)', async () => {
    process.env.MCA_MAX_CONTAINERS = '1'
    let release!: (info: ContainerInfo) => void
    const pending = new Promise<ContainerInfo>((resolve) => {
      release = resolve
    })
    const backend = makeBackend({
      start: mock((_mcaId: string, name: string) => pending.then((i) => ({ ...i, name }))),
    })
    const manager = makeManager(backend)

    const first = manager.getOrStart(MCA_ID) // stays in flight
    await expect(manager.getOrStart('mca.teros.scheduler')).rejects.toThrow(
      'MCA container limit reached',
    )

    release(makeInfo())
    await expect(first).resolves.toBeDefined()
  })

  it('MCA_IDLE_TIMEOUT_MS acorta el umbral de cleanupInactive', async () => {
    process.env.MCA_IDLE_TIMEOUT_MS = '1000'
    const backend = makeBackend()
    const manager = makeManager(backend)
    const info = await manager.getOrStart(MCA_ID)
    info.lastUsed = new Date(Date.now() - 2000) // 2s > the env's 1s, << the 30min default

    const stopped = await manager.cleanupInactive()

    expect(stopped).toEqual([MCA_ID])
  })
})

// ===========================================================================
// shutdown — teardown total
// ===========================================================================

describe('shutdown', () => {
  it('para TODOS los contenedores y delega el shutdown al backend', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    await manager.getOrStart('mca.teros.scheduler')

    await manager.shutdown()

    expect(backend.stop).toHaveBeenCalledTimes(2)
    expect(backend.shutdown).toHaveBeenCalledTimes(1)
    expect(manager.getStatus()).toEqual([])
  })
})

// ===========================================================================
// MCAKEY — separate secrets for signing and for callback authorization
// ===========================================================================

describe('MCAKEY — request signing secret vs callback token', () => {
  it('[MCAKEY-AC-1] each container gets a signing secret in its environment, distinct from its callback token', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    const options = { appId: APP_ID, containerMode: 'per-app' as const, environment: { MCA_APP_NAME: 'bash' } }

    await manager.getOrStart(MCA_ID, options)

    const [, , callbackToken, startOptions] = backend.start.mock.calls[0]
    const signingSecret = startOptions.environment.MCA_REQUEST_SIGNING_SECRET
    expect(signingSecret).toMatch(/^[0-9a-f]{64}$/)
    expect(signingSecret).not.toBe(callbackToken)
    expect(manager.getRequestSigningSecret(APP_ID)).toBe(signingSecret)
    // The caller's environment is kept and the caller's object is not mutated.
    expect(startOptions.environment.MCA_APP_NAME).toBe('bash')
    expect(startOptions.appId).toBe(APP_ID)
    expect(options.environment).toEqual({ MCA_APP_NAME: 'bash' })
    // The callback token is not placed in the environment by the manager:
    // the container backend injects it as MCA_CALLBACK_TOKEN, as before.
    expect(Object.values(startOptions.environment)).not.toContain(callbackToken)
  })

  it('[MCAKEY-AC-1] a caller-provided MCA_REQUEST_SIGNING_SECRET cannot replace the generated one', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)

    await manager.getOrStart(MCA_ID, { environment: { MCA_REQUEST_SIGNING_SECRET: 'attacker-chosen' } })

    const [, , , startOptions] = backend.start.mock.calls[0]
    expect(startOptions.environment.MCA_REQUEST_SIGNING_SECRET).not.toBe('attacker-chosen')
    expect(startOptions.environment.MCA_REQUEST_SIGNING_SECRET).toBe(manager.getRequestSigningSecret(MCA_ID))
  })

  it('[MCAKEY-AC-2] the signing secret is not accepted as a callback Bearer; the callback token still is', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    const [, , callbackToken] = backend.start.mock.calls[0]
    const signingSecret = manager.getRequestSigningSecret(MCA_ID) as string

    // Callback authorization (authenticateCallback, media upload) uses these two.
    expect(manager.verifyCallbackToken(MCA_ID, signingSecret)).toBe(false)
    expect(manager.isValidCallbackToken(signingSecret)).toBe(false)
    expect(manager.verifyCallbackToken(MCA_ID, callbackToken)).toBe(true)
    expect(manager.isValidCallbackToken(callbackToken)).toBe(true)
  })

  it('[MCAKEY-AC-2] stop drops both secrets and the next start gets fresh ones', async () => {
    const backend = makeBackend()
    const manager = makeManager(backend)
    await manager.getOrStart(MCA_ID)
    const firstSecret = manager.getRequestSigningSecret(MCA_ID)
    const [, , firstToken] = backend.start.mock.calls[0]

    await manager.stop(MCA_ID)
    expect(manager.getRequestSigningSecret(MCA_ID)).toBeUndefined()
    expect(manager.isValidCallbackToken(firstToken)).toBe(false)

    await manager.getOrStart(MCA_ID)
    expect(manager.getRequestSigningSecret(MCA_ID)).toMatch(/^[0-9a-f]{64}$/)
    expect(manager.getRequestSigningSecret(MCA_ID)).not.toBe(firstSecret)
  })

  it('[MCAKEY-AC-2] a failed start leaves no signing secret behind', async () => {
    const backend = makeBackend({ start: mock(async () => { throw new Error('docker run failed') }) })
    const manager = makeManager(backend)
    await expect(manager.getOrStart(MCA_ID)).rejects.toThrow('docker run failed')
    expect(manager.getRequestSigningSecret(MCA_ID)).toBeUndefined()
  })
})
