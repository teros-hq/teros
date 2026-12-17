/**
 * Unit — DockerContainerBackend (TER-471).
 *
 * Mocked boundary: `child_process.spawn/spawnSync` (via mock.module, same
 * pattern as email-service.test.ts) + the health check's `global.fetch`.
 * Everything else is real code. The SUT runs docker via async spawn
 * (execDocker) — only ensureEgressNetwork still uses spawnSync (once per
 * process).
 *
 * Covers: sanitization (name/port), allocatePort (cross-platform via
 * net.createServer, regression TER-559), EXACT docker run command
 * construction, resource limits (--cpus/--memory), error paths with port
 * release, isActuallyRunning, cleanupOrphans with unsafe-name defense, and
 * waitForHealthy.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test'

const execFileSyncMock = mock<(cmd: string, args: string[], opts?: unknown) => string>(() => '')
const spawnSyncMock = mock<(cmd: string, args: string[], opts?: unknown) => unknown>(() => ({
  status: 0,
  stdout: 'cid\n',
  stderr: '',
}))

/**
 * Async `spawn` fake: each call consults `spawnScript(args)` to decide
 * {status, stdout, stderr} or `error` (the child's 'error' event, e.g. ENOENT).
 * Emission happens in a microtask so the SUT registers its handlers first
 * (it attaches them synchronously right after spawn()).
 */
type FakeSpawnResult = { status: number | null; stdout?: string; stderr?: string; error?: Error }
const spawnScript = mock<(args: string[]) => FakeSpawnResult>(() => ({
  status: 0,
  stdout: 'cid\n',
  stderr: '',
}))
const spawnMock = mock((_cmd: string, args: string[], _opts?: unknown) => {
  const res = spawnScript(args)
  const dataHandlers: Record<string, (d: string) => void> = {}
  const lifecycle: Record<string, (arg?: unknown) => void> = {}
  const child = {
    stdout: {
      on: (ev: string, cb: (d: string) => void) => {
        if (ev === 'data') dataHandlers.stdout = cb
      },
    },
    stderr: {
      on: (ev: string, cb: (d: string) => void) => {
        if (ev === 'data') dataHandlers.stderr = cb
      },
    },
    once: (ev: string, cb: (arg?: unknown) => void) => {
      lifecycle[ev] = cb
      return child
    },
    kill: () => {},
  }
  queueMicrotask(() => {
    if (res.error) {
      lifecycle.error?.(res.error)
      return
    }
    if (res.stdout) dataHandlers.stdout?.(res.stdout)
    if (res.stderr) dataHandlers.stderr?.(res.stderr)
    lifecycle.close?.(res.status)
  })
  return child
})

/** Args of every docker invocation made via spawn, in order. */
const dockerCalls = () => spawnMock.mock.calls.map((c) => c[1] as string[])
/** Args of the first `docker run` made via spawn. */
const runArgs = () => dockerCalls().find((a) => a[0] === 'run')

// biome-ignore lint/suspicious/noExplicitAny: passthrough of the native module
const realChildProcess = require('node:child_process') as any

// Only the functions the SUT uses are replaced; the rest of the real
// module stays intact so other consumers of the import-graph do not break.
mock.module('child_process', () => ({
  ...realChildProcess,
  execFileSync: execFileSyncMock,
  spawnSync: spawnSyncMock,
  spawn: spawnMock,
}))

// `bun test tests/` shares a process across files: restore the real module
// at the end so later tests using child_process are not polluted.
afterAll(() => {
  mock.module('child_process', () => realChildProcess)
})

// `net.createServer` boundary of the port check (isPortFree). It is controlled by
// `occupiedPorts`: a port in the set makes the bind emit 'error' (busy);
// the rest emit 'listening' (free). Restored in afterAll (mock.module is
// global per process in bun). TER-559.
const occupiedPorts = new Set<number>()
// biome-ignore lint/suspicious/noExplicitAny: passthrough of the native module
const realNet = require('node:net') as any
mock.module('net', () => ({
  ...realNet,
  createServer: () => {
    const handlers: Record<string, (arg?: unknown) => void> = {}
    return {
      once(ev: string, cb: (arg?: unknown) => void) {
        handlers[ev] = cb
        return this
      },
      listen(port: number) {
        queueMicrotask(() =>
          occupiedPorts.has(port)
            ? handlers.error?.(new Error('EADDRINUSE'))
            : handlers.listening?.(),
        )
        return this
      },
      close(cb?: () => void) {
        cb?.()
      },
    }
  },
}))
afterAll(() => {
  mock.module('net', () => realNet)
})

import {
  assertSafeContainerName,
  assertSafePort,
  DockerContainerBackend,
  NETWORK_IPS_FORMAT,
  type DockerContainerBackendConfig,
} from '../../src/services/docker-container-backend'

function makeConfig(overrides: Partial<DockerContainerBackendConfig> = {}): DockerContainerBackendConfig {
  return {
    mcaBasePath: '/srv/teros/mcas',
    dockerImage: 'teros-mca-runtime:latest',
    hostGateway: null,
    backendPort: 10001,
    portRange: { min: 4000, max: 4002 }, // 2 candidatos → tests deterministas
    ...overrides,
  }
}

const realFetch = global.fetch
let randomSpy: ReturnType<typeof spyOn> | undefined

beforeEach(() => {
  occupiedPorts.clear()
  execFileSyncMock.mockReset()
  execFileSyncMock.mockImplementation(() => '')
  spawnSyncMock.mockReset()
  spawnSyncMock.mockImplementation(() => ({ status: 0, stdout: 'cid\n', stderr: '' }))
  spawnScript.mockReset()
  spawnScript.mockImplementation(() => ({ status: 0, stdout: 'cid\n', stderr: '' }))
  spawnMock.mockClear()
})

afterEach(() => {
  global.fetch = realFetch
  randomSpy?.mockRestore()
  randomSpy = undefined
})

/** Deterministic Math.random: returns the sequence and then repeats the last one. */
function fixRandom(...values: number[]): void {
  let i = 0
  randomSpy = spyOn(Math, 'random').mockImplementation(() => values[Math.min(i++, values.length - 1)])
}

function healthyFetch(): void {
  global.fetch = mock(async () => new Response('ok', { status: 200 })) as unknown as typeof fetch
}

// ===========================================================================
// Sanitization
// ===========================================================================

describe('assertSafeContainerName', () => {
  it('acepta nombres docker válidos', () => {
    for (const name of ['mca-teros-bash', 'a', 'A1', 'x.y_z-9', `a${'b'.repeat(254)}`]) {
      expect(() => assertSafeContainerName(name)).not.toThrow()
    }
  })

  it('rechaza vacío, no-string, >255 y metacaracteres de shell', () => {
    expect(() => assertSafeContainerName('')).toThrow('non-empty')
    // biome-ignore lint/suspicious/noExplicitAny: boundary with untyped input
    expect(() => assertSafeContainerName(42 as any)).toThrow('non-empty')
    expect(() => assertSafeContainerName(`a${'b'.repeat(255)}`)).toThrow('too long')
    for (const name of ['-empieza-mal', '.dot', 'a;b', 'a b', 'a$(x)', 'a|b', 'a`b`', 'a\nb']) {
      expect(() => assertSafeContainerName(name)).toThrow('Invalid container name')
    }
  })
})

describe('assertSafePort', () => {
  it('acepta el rango TCP completo y rechaza el resto', () => {
    expect(() => assertSafePort(1)).not.toThrow()
    expect(() => assertSafePort(65535)).not.toThrow()
    for (const port of [0, 65536, -1, 1.5, Number.NaN]) {
      expect(() => assertSafePort(port)).toThrow('Invalid port number')
    }
  })
})

// ===========================================================================
// allocatePort / releasePort
// ===========================================================================

describe('allocatePort', () => {
  it('devuelve un puerto libre del rango y lo reserva (la 2ª llamada da otro)', async () => {
    fixRandom(0, 0, 0.5) // 4000 · (4000 usado→retry) · 4001
    const backend = new DockerContainerBackend(makeConfig())

    expect(await backend.allocatePort()).toBe(4000)
    expect(await backend.allocatePort()).toBe(4001)
  })

  it('salta un puerto ocupado (bind emite EADDRINUSE)', async () => {
    fixRandom(0, 0.5)
    occupiedPorts.add(4000)
    const backend = new DockerContainerBackend(makeConfig())

    expect(await backend.allocatePort()).toBe(4001)
  })

  it('agotado el rango → "No available ports"', async () => {
    fixRandom(0, 0.5)
    occupiedPorts.add(4000)
    occupiedPorts.add(4001)
    const backend = new DockerContainerBackend(makeConfig())

    await expect(backend.allocatePort()).rejects.toThrow('No available ports in range 4000-4002')
  })

  it('REGRESSION TER-559: comprueba puertos con net.createServer, no con `ss` (cross-platform)', async () => {
    // The bug: `ss -tln` is Linux-only and missing from the backend's alpine image →
    // ENOENT on every candidate → it exhausts the range even when ports are free. The fix
    // uses net.createServer (a real bind), which does not depend on iproute2.
    fixRandom(0)
    execFileSyncMock.mockClear()
    const backend = new DockerContainerBackend(makeConfig())

    expect(await backend.allocatePort()).toBe(4000)
    expect(execFileSyncMock.mock.calls.filter((c) => c[0] === 'ss')).toEqual([])
  })

  it('releasePort devuelve el puerto al pool', async () => {
    fixRandom(0, 0)
    const backend = new DockerContainerBackend(makeConfig())
    const port = await backend.allocatePort()

    backend.releasePort(port)

    expect(await backend.allocatePort()).toBe(port)
  })
})

// ===========================================================================
// start — exact construction of the docker run
// ===========================================================================

describe('start', () => {
  it('happy path: dockerArgs EXACTOS, rm previo, info running', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok123')

    // Stale-container cleanup BEFORE the run, then the run — both via spawn
    const calls = dockerCalls()
    expect(calls[0]).toEqual(['rm', '-f', 'mca-teros-bash'])
    expect(calls[1]).toEqual([
      'run', '-d',
      '--name', 'mca-teros-bash',
      // No -p: ports are not published to the host (workspace isolation, Capa A)
      // Hardening flags (9786dc263 / ae71d7f6f)
      '--security-opt', 'no-new-privileges',
      '--pids-limit', '512',
      // Init process reaps zombies (MCAINIT-REQ-1)
      '--init',
      '--cap-drop', 'NET_RAW',
      // MCA source mounted read-only (14902e189); the SDK is the image's (DEP-REQ-21)
      '-v', '/srv/teros/mcas/mca.teros.bash:/app/mca:ro',
      '-e', 'MCA_TRANSPORT=http',
      '-e', 'MCA_HTTP_PORT=3000',
      '-e', 'MCA_CALLBACK_BASE_URL=http://host.docker.internal:10001',
      '-e', 'MCA_CALLBACK_TOKEN=tok123',
      'teros-mca-runtime:latest',
    ])
    expect(info).toMatchObject({
      name: 'mca-teros-bash',
      mcaId: 'mca.teros.bash',
      hostPort: 0, // No host port — container is reached by DNS name on its network
      containerPort: 3000,
      status: 'running',
      baseUrl: 'http://localhost:3000', // No network → localhost fallback, port 3000
    })
  })

  it('[DEP-AC-36] the host SDK is not mounted unless MCA_HOST_SDK asks for it, so the runtime keeps its baked SDK', async () => {
    fixRandom(0, 0.5)
    healthyFetch()
    await new DockerContainerBackend(makeConfig()).start('mca.teros.bash', 'mca-teros-bash', 'tok123')
    await new DockerContainerBackend(makeConfig({ hostSdk: true })).start('mca.teros.bash', 'mca-teros-bash', 'tok123')
    const [prod, dev] = dockerCalls().filter((a) => a[0] === 'run')
    expect(prod).toContain('/srv/teros/mcas/mca.teros.bash:/app/mca:ro')
    expect(prod.some((a) => a.includes('/opt/teros/packages') || a.includes('/opt/teros/node_modules'))).toBe(false)
    expect(dev).toContain('/srv/teros/mcas/../packages:/opt/teros/packages:ro')
    expect(dev).toContain('/srv/teros/mcas/../packages/../node_modules:/opt/teros/node_modules:ro')
  })

  it('[DEP-AC-36] the factory honours MCA_HOST_SDK=1 (Developer Mode sets it on its container agent) and mounts no host SDK without it', async () => {
    const { createDockerContainerBackend } = await import('../../src/services/docker-backend-factory')
    const { mcaSourceMounts } = await import('../../src/services/mca-source-mounts')
    const before = process.env.MCA_HOST_SDK
    try {
      const mounts = (value: string | undefined) => {
        if (value === undefined) delete process.env.MCA_HOST_SDK
        else process.env.MCA_HOST_SDK = value
        const { config } = createDockerContainerBackend({ mcaBasePath: '/src/teros/mcas', backendPort: 10001 }) as unknown as { config: { mcaBasePath: string; hostSdk?: boolean } }
        return mcaSourceMounts(config.mcaBasePath, 'mca.teros.bash', config.hostSdk)
      }
      expect(mounts('1')).toContain('/src/teros/mcas/../packages:/opt/teros/packages:ro')
      expect(mounts('1')).toContain('/src/teros/mcas/../packages/../node_modules:/opt/teros/node_modules:ro')
      expect(mounts(undefined)).toEqual(['-v', '/src/teros/mcas/mca.teros.bash:/app/mca:ro'])
    } finally {
      if (before === undefined) delete process.env.MCA_HOST_SDK
      else process.env.MCA_HOST_SDK = before
    }
  })

  it('[MCAINIT-AC-1] docker run includes --init so an init process reaps orphaned children', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok123')

    const run = dockerCalls()[1]
    expect(run[0]).toBe('run')
    expect(run).toContain('--init')
  })

  it('hostGateway Linux añade --add-host en la posición correcta', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig({ hostGateway: '172.17.0.1' }))

    await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok')

    const args = runArgs() as string[]
    const idx = args.indexOf('--add-host=host.docker.internal:172.17.0.1')
    expect(idx).toBeGreaterThan(-1)
    // --add-host comes after the hardening flags (last: --cap-drop NET_RAW), before the -v mounts
    expect(args[idx - 2]).toBe('--cap-drop')
    expect(args[idx + 1]).toBe('-v')
  })

  it('defaultCpus/defaultMemoryMb del config añaden --cpus/--memory/--memory-swap', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig({ defaultCpus: 1, defaultMemoryMb: 1024 }))

    await backend.start('mca.x', 'mca-x', 'tok')

    const joined = (runArgs() as string[]).join(' ')
    expect(joined).toContain('--cpus 1')
    // --memory-swap == --memory: no swap, so a leaking MCA gets OOM-killed instead of dragging the host
    expect(joined).toContain('--memory 1024m --memory-swap 1024m')
  })

  it('options.cpus/memoryMb (manifest runtime.resources) pisan el default del config', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig({ defaultCpus: 1, defaultMemoryMb: 1024 }))

    await backend.start('mca.x', 'mca-x', 'tok', { cpus: 2, memoryMb: 2048 })

    const joined = (runArgs() as string[]).join(' ')
    expect(joined).toContain('--cpus 2')
    expect(joined).toContain('--memory 2048m --memory-swap 2048m')
  })

  it('sin defaults ni options no se añaden flags de recursos (comportamiento previo)', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    await backend.start('mca.x', 'mca-x', 'tok')

    const joined = (runArgs() as string[]).join(' ')
    expect(joined).not.toContain('--cpus')
    expect(joined).not.toContain('--memory')
  })

  it('options: network, appId, image override, env extra (null saltado), volumes ro/rw', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    await backend.start('mca.teros.scheduler', 'mca-teros-scheduler', 'tok', {
      dockerNetwork: 'teros_teros-network',
      appId: 'app_abc',
      image: 'custom:1.0',
      // biome-ignore lint/suspicious/noExplicitAny: intentional null for the filter
      environment: { FOO: 'bar', NADA: null as any },
      volumes: [
        { hostPath: '/data/x', containerPath: '/x', readOnly: true },
        { hostPath: '/data/y', containerPath: '/y' },
      ],
    })

    const args = runArgs() as string[]
    expect(args).toContain('--network')
    expect(args[args.indexOf('--network') + 1]).toBe('teros_teros-network')
    expect(args).toContain('MCA_APP_ID=app_abc')
    expect(args).toContain('FOO=bar')
    expect(args.join(' ')).not.toContain('NADA')
    expect(args).toContain('/data/x:/x:ro')
    expect(args).toContain('/data/y:/y:rw')
    expect(args[args.length - 1]).toBe('custom:1.0') // la imagen SIEMPRE al final
  })

  it('con network: resolveContainerIP actualiza baseUrl con la IP del contenedor', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    // Mock: docker run returns container ID, docker inspect returns IPs
    spawnScript.mockImplementation((args) => {
      if (args[0] === 'run') return { status: 0, stdout: 'cid123\n', stderr: '' }
      if (args[0] === 'inspect') return { status: 0, stdout: 'teros_ws_test123=172.18.0.3 \n', stderr: '' }
      if (args[0] === 'rm') return { status: 0, stdout: '', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    })

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetwork: 'teros_ws_test123',
    })

    // baseUrl should use the resolved IP, not the container name
    expect(info.baseUrl).toBe('http://172.18.0.3:3000')
    expect(info.status).toBe('running')

    // Verify docker inspect was called with the right format
    const inspectCalls = dockerCalls().filter((a) => a[0] === 'inspect')
    expect(inspectCalls.length).toBeGreaterThan(0)
    expect(inspectCalls[0]).toContain(NETWORK_IPS_FORMAT)
    expect(inspectCalls[0]).toContain('mca-teros-bash')
  })

  it('con varias redes: usa la IP de la red primaria aunque docker liste las redes por orden alfabético', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    spawnScript.mockImplementation((args) => {
      if (args[0] === 'run') return { status: 0, stdout: 'cid\n', stderr: '' }
      if (args[0] === 'inspect') {
        return { status: 0, stdout: 'teros_egress=172.20.0.2 teros_ws_test123=172.18.0.3 \n', stderr: '' }
      }
      if (args[0] === 'rm') return { status: 0, stdout: '', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    })

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetworks: ['teros_ws_test123', 'teros_egress'],
    })

    expect(info.baseUrl).toBe('http://172.18.0.3:3000')
  })

  it('con network: docker inspect falla → mantiene DNS name fallback, NO crashea', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    spawnScript.mockImplementation((args) => {
      if (args[0] === 'run') return { status: 0, stdout: 'cid\n', stderr: '' }
      if (args[0] === 'inspect') return { status: 1, stdout: '', stderr: 'inspect error' }
      if (args[0] === 'rm') return { status: 0, stdout: '', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    })

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetwork: 'teros_ws_test123',
    })

    // Falls back to container name as hostname
    expect(info.baseUrl).toBe('http://mca-teros-bash:3000')
    expect(info.status).toBe('running')
  })

  it('sin network: NO hace docker inspect, baseUrl usa advertiseHost', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok')

    // No network → no inspect call, baseUrl uses localhost fallback
    expect(info.baseUrl).toBe('http://localhost:3000')
    const inspectCalls = dockerCalls().filter((a) => a[0] === 'inspect')
    expect(inspectCalls).toEqual([])
  })

  it('docker run con status != 0 → throw con stderr', async () => {
    fixRandom(0, 0)
    spawnScript.mockImplementation((args) =>
      args[0] === 'run' ? { status: 1, stdout: '', stderr: 'boom' } : { status: 0 },
    )
    const backend = new DockerContainerBackend(makeConfig())

    await expect(backend.start('mca.x', 'mca-x', 'tok')).rejects.toThrow('docker run failed: boom')

    // No port is allocated/released anymore (workspace isolation, Capa A).
    // allocatePort() still works independently for backward compat.
    expect(await backend.allocatePort()).toBe(4000)
  })

  it('spawn emite error (docker no instalado) → throw', async () => {
    fixRandom(0, 0)
    spawnScript.mockImplementation((args) =>
      args[0] === 'run' ? { status: null, error: new Error('ENOENT docker') } : { status: 0 },
    )
    const backend = new DockerContainerBackend(makeConfig())

    await expect(backend.start('mca.x', 'mca-x', 'tok')).rejects.toThrow('ENOENT docker')
    expect(await backend.allocatePort()).toBe(4000)
  })

  it('nombre de contenedor inválido → rechaza ANTES de tocar docker', async () => {
    const backend = new DockerContainerBackend(makeConfig())

    await expect(backend.start('mca.x', 'mca-x; rm -rf /', 'tok')).rejects.toThrow(
      'Invalid container name',
    )
    expect(spawnMock).not.toHaveBeenCalled()
    expect(spawnSyncMock).not.toHaveBeenCalled()
  })
})

// ===========================================================================
// ensureEgressNetwork — egress subnet-overlap fallback (fix/egress-subnet-overlap)
// ===========================================================================

describe('ensureEgressNetwork (egress network creation)', () => {
  const TEROS_EGRESS = 'teros_egress'

  // spawnSync answers per docker subcommand (inspect | create); the docker
  // run goes through the async spawn (spawnScript default: status 0).
  function networkScript(opts: {
    exists?: boolean
    fixedStatus?: number
    fixedStderr?: string
    autoStatus?: number
    autoStderr?: string
  }) {
    spawnSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      const a = args.join(' ')
      if (a.startsWith('network inspect')) {
        return { status: opts.exists ? 0 : 1, stdout: '', stderr: opts.exists ? '' : 'not found' }
      }
      if (a.startsWith('network create') && a.includes('--subnet')) {
        return { status: opts.fixedStatus ?? 0, stdout: 'netid\n', stderr: opts.fixedStderr ?? '' }
      }
      if (a.startsWith('network create')) {
        return { status: opts.autoStatus ?? 0, stdout: 'netid\n', stderr: opts.autoStderr ?? '' }
      }
      return { status: 0, stdout: 'cid\n', stderr: '' }
    })
  }

  const createCalls = () =>
    spawnSyncMock.mock.calls.filter((c) => (c[1] as string[]).slice(0, 2).join(' ') === 'network create')

  it('subnet fija libre → crea con --subnet, sin fallback', async () => {
    fixRandom(0)
    healthyFetch()
    networkScript({ exists: false, fixedStatus: 0 })
    const backend = new DockerContainerBackend(makeConfig())

    await backend.start('mca.teros.http', 'mca-teros-http', 'tok', { dockerNetwork: TEROS_EGRESS })

    const creates = createCalls()
    expect(creates).toHaveLength(1)
    expect((creates[0][1] as string[]).join(' ')).toContain('--subnet')
  })

  it('"Pool overlaps" en la subnet fija → fallback a subnet auto (sin --subnet); start NO falla', async () => {
    fixRandom(0)
    healthyFetch()
    networkScript({
      exists: false,
      fixedStatus: 1,
      fixedStderr: 'invalid pool request: Pool overlaps with other one on this address space',
      autoStatus: 0,
    })
    const backend = new DockerContainerBackend(makeConfig())

    // Without the fallback (previous code) this would throw "[EGRESS_NET] failed to create".
    await expect(
      backend.start('mca.teros.http', 'mca-teros-http', 'tok', { dockerNetwork: TEROS_EGRESS }),
    ).resolves.toMatchObject({ status: 'running' })

    const creates = createCalls()
    expect(creates).toHaveLength(2) // intento con subnet fija + fallback auto
    expect((creates[0][1] as string[]).join(' ')).toContain('--subnet')
    expect((creates[1][1] as string[]).join(' ')).not.toContain('--subnet')
  })

  it('red ya existente → no intenta crear', async () => {
    fixRandom(0)
    healthyFetch()
    networkScript({ exists: true })
    const backend = new DockerContainerBackend(makeConfig())

    await backend.start('mca.teros.http', 'mca-teros-http', 'tok', { dockerNetwork: TEROS_EGRESS })

    expect(createCalls()).toEqual([])
  })

  it('ambos creates fallan (no es "already exists") → throw [EGRESS_NET]', async () => {
    fixRandom(0)
    healthyFetch()
    networkScript({
      exists: false,
      fixedStatus: 1,
      fixedStderr: 'Pool overlaps',
      autoStatus: 1,
      autoStderr: 'some other docker error',
    })
    const backend = new DockerContainerBackend(makeConfig())

    await expect(
      backend.start('mca.teros.http', 'mca-teros-http', 'tok', { dockerNetwork: TEROS_EGRESS }),
    ).rejects.toThrow('[EGRESS_NET] failed to create teros_egress')
  })

  it('un create concurrente que pierde la carrera ("already exists") NO lanza', async () => {
    fixRandom(0)
    healthyFetch()
    networkScript({
      exists: false,
      fixedStatus: 1,
      fixedStderr: 'Error response from daemon: network with name teros_egress already exists',
    })
    const backend = new DockerContainerBackend(makeConfig())

    await expect(
      backend.start('mca.teros.http', 'mca-teros-http', 'tok', { dockerNetwork: TEROS_EGRESS }),
    ).resolves.toMatchObject({ status: 'running' })

    // "already exists" on the fixed attempt → the fallback is not tried.
    expect(createCalls()).toHaveLength(1)
  })
})

// ===========================================================================
// stop / isActuallyRunning
// ===========================================================================

describe('stop', () => {
  it('hace docker rm -f y traga el error si ya no existe', async () => {
    const backend = new DockerContainerBackend(makeConfig())
    await backend.stop('mca-teros-bash')
    expect(dockerCalls()[0]).toEqual(['rm', '-f', 'mca-teros-bash'])

    spawnScript.mockImplementation(() => ({ status: null, error: new Error('No such container') }))
    await expect(backend.stop('mca-teros-bash')).resolves.toBeUndefined()
  })

  it('valida el nombre antes del comando', async () => {
    const backend = new DockerContainerBackend(makeConfig())
    await expect(backend.stop('a;b')).rejects.toThrow('Invalid container name')
    expect(spawnMock).not.toHaveBeenCalled()
  })
})

describe('isActuallyRunning', () => {
  it.each([
    ['true\n', true],
    ['false\n', false],
  ])('inspect devuelve %p → %p', async (output, expected) => {
    spawnScript.mockImplementation(() => ({ status: 0, stdout: output as string }))
    const backend = new DockerContainerBackend(makeConfig())
    expect(await backend.isActuallyRunning('mca-x')).toBe(expected as boolean)
  })

  it('contenedor inexistente (inspect status != 0) → false', async () => {
    spawnScript.mockImplementation(() => ({ status: 1, stderr: 'No such object' }))
    const backend = new DockerContainerBackend(makeConfig())
    expect(await backend.isActuallyRunning('mca-x')).toBe(false)
  })

  it('docker no disponible (spawn emite error) → false', async () => {
    spawnScript.mockImplementation(() => ({ status: null, error: new Error('ENOENT') }))
    const backend = new DockerContainerBackend(makeConfig())
    expect(await backend.isActuallyRunning('mca-x')).toBe(false)
  })
})

// ===========================================================================
// cleanupOrphans
// ===========================================================================

describe('cleanupOrphans', () => {
  it('elimina cada contenedor mca-* listado por docker ps', async () => {
    spawnScript.mockImplementation((args) =>
      args[0] === 'ps' ? { status: 0, stdout: 'mca-a\nmca-b\n' } : { status: 0 },
    )
    const backend = new DockerContainerBackend(makeConfig())

    await backend.cleanupOrphans()

    const rmCalls = dockerCalls().filter((a) => a[0] === 'rm')
    expect(rmCalls.map((a) => a[2])).toEqual(['mca-a', 'mca-b'])
  })

  it('un nombre unsafe devuelto por docker se SALTA pero el resto se limpia', async () => {
    spawnScript.mockImplementation((args) =>
      args[0] === 'ps' ? { status: 0, stdout: 'mca-a\nmca-evil;rm\nmca-b\n' } : { status: 0 },
    )
    const backend = new DockerContainerBackend(makeConfig())

    await backend.cleanupOrphans()

    const rmCalls = dockerCalls().filter((a) => a[0] === 'rm')
    expect(rmCalls.map((a) => a[2])).toEqual(['mca-a', 'mca-b'])
  })

  it('docker ps falla → best-effort, no crashea; sin output → no rm', async () => {
    spawnScript.mockImplementation(() => ({ status: null, error: new Error('docker daemon down') }))
    const backend = new DockerContainerBackend(makeConfig())
    await expect(backend.cleanupOrphans()).resolves.toBeUndefined()

    spawnScript.mockReset()
    spawnScript.mockImplementation(() => ({ status: 0, stdout: '' }))
    spawnMock.mockClear()
    await backend.cleanupOrphans()
    const rmCalls = dockerCalls().filter((a) => a[0] === 'rm')
    expect(rmCalls).toEqual([])
  })
})

// ===========================================================================
// waitForHealthy
// ===========================================================================

describe('waitForHealthy', () => {
  function info(baseUrl = 'http://localhost:4000') {
    return {
      name: 'mca-x',
      mcaId: 'mca.x',
      hostPort: 4000,
      containerPort: 3000,
      status: 'starting' as const,
      startedAt: new Date(),
      lastUsed: new Date(),
      baseUrl,
    }
  }

  it('cualquier status <500 cuenta como healthy (p.ej. 404 del /health ausente)', async () => {
    global.fetch = mock(async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
    const backend = new DockerContainerBackend(makeConfig())
    // biome-ignore lint/suspicious/noExplicitAny: private method — repo pattern
    await expect((backend as any).waitForHealthy(info(), 500)).resolves.toBeUndefined()
  })

  it('5xx NO cuenta como healthy → timeout', async () => {
    global.fetch = mock(async () => new Response('err', { status: 503 })) as unknown as typeof fetch
    const backend = new DockerContainerBackend(makeConfig())
    // biome-ignore lint/suspicious/noExplicitAny: private method — repo pattern
    await expect((backend as any).waitForHealthy(info(), 120)).rejects.toThrow(
      'did not become healthy within 120ms',
    )
  })

  it('fetch que lanza (contenedor aún sin puerto) → reintenta hasta timeout', async () => {
    global.fetch = mock(async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const backend = new DockerContainerBackend(makeConfig())
    // biome-ignore lint/suspicious/noExplicitAny: private method — repo pattern
    await expect((backend as any).waitForHealthy(info(), 120)).rejects.toThrow('did not become healthy')
  })
})

// ===========================================================================
// Two-host mode (hotfix incident 2026-09-10) — CONTAINER_AGENT_ADVERTISE_HOST
//
// With advertiseHost (remote agent on int5, core on LXC 100) the backend CANNOT
// route to the container's bridge IP (172.x of the exec host, with
// subnet collision against the core's local bridges). The hotfix
// contract: publish the port ONLY on the tunnel IP (never 0.0.0.0) and
// announce advertiseHost:port as baseUrl. Without advertiseHost (pre/raw,
// single-host) the workspace-network isolation behavior stays
// intact (no -p, baseUrl = bridge IP).
// ===========================================================================

describe('start — two-host mode (advertiseHost)', () => {
  const ADVERTISE = '10.99.0.2'

  it('publica el puerto bind SOLO a la IP del túnel y anuncia advertiseHost:port', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig({ advertiseHost: ADVERTISE }))

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetworks: ['teros_ws_x'],
    })

    const args = runArgs() as string[]
    // -p <tunnel-ip>:<hostPort>:3000 — NEVER 0.0.0.0 nor a bare hostPort:3000
    const pIdx = args.indexOf('-p')
    expect(pIdx).toBeGreaterThan(-1)
    expect(args[pIdx + 1]).toBe(`${ADVERTISE}:4000:3000`)
    expect(args).not.toContain('0.0.0.0:4000:3000')
    // baseUrl anunciado = tunnel IP + published port
    expect(info.baseUrl).toBe(`http://${ADVERTISE}:4000`)
    expect(info.hostPort).toBe(4000)
    expect(info.status).toBe('running')
  })

  it('NO ejecuta docker inspect ni pisa el baseUrl anunciado con la IP de bridge', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig({ advertiseHost: ADVERTISE }))

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetworks: ['teros_ws_x'],
    })

    // The inspect (bridge IP resolution) is disabled in two-host:
    // the bridge IP is NOT routable from the core.
    const inspectCalls = dockerCalls().filter((a) => a[0] === 'inspect')
    expect(inspectCalls).toEqual([])
    expect(info.baseUrl).toBe(`http://${ADVERTISE}:4000`)
  })

  it('docker run falla → libera el puerto publicado de vuelta al pool', async () => {
    fixRandom(0, 0)
    spawnScript.mockImplementation((args) =>
      args[0] === 'run' ? { status: 1, stdout: '', stderr: 'boom' } : { status: 0 },
    )
    const backend = new DockerContainerBackend(makeConfig({ advertiseHost: ADVERTISE }))

    await expect(
      backend.start('mca.x', 'mca-x', 'tok', { dockerNetworks: ['teros_ws_x'] }),
    ).rejects.toThrow('docker run failed: boom')

    // Port 4000 (consumed by the first attempt) is free again
    expect(await backend.allocatePort(ADVERTISE)).toBe(4000)
  })

  it('sin advertiseHost (single-host): sin -p, hostPort 0, baseUrl por IP de bridge — Capa A intacta', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    const info = await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetworks: ['teros_ws_x'],
    })

    const args = runArgs() as string[]
    expect(args).not.toContain('-p')
    expect(info.hostPort).toBe(0)
    // DNS placeholder → replaced by the bridge IP via inspect (mock returns 'cid')
    expect(info.baseUrl).toMatch(/^http:\/\/(mca-teros-bash|172\.|cid):3000$/)
    const inspectCalls = dockerCalls().filter((a) => a[0] === 'inspect')
    expect(inspectCalls.length).toBe(1)
  })
})

describe('compose peers on workspace networks', () => {
  const PEERS = { backendContainerName: 'teros-backend', agentContainerName: 'teros-container-agent' }

  it('connects the backend and the agent to the workspace network before docker run', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig(PEERS))

    await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok', {
      dockerNetworks: ['teros_ws_abc', 'teros_egress'],
    })

    const calls = dockerCalls()
    const connects = calls.filter((a) => a[0] === 'network' && a[1] === 'connect')
    expect(connects).toContainEqual(['network', 'connect', 'teros_ws_abc', 'teros-backend'])
    expect(connects).toContainEqual(['network', 'connect', 'teros_ws_abc', 'teros-container-agent'])
    expect(connects.some((a) => a[3] === 'teros-backend' && a[2] === 'teros_egress')).toBe(false)
    const firstPeer = calls.findIndex((a) => a[1] === 'connect' && a[3] === 'teros-backend')
    expect(firstPeer).toBeLessThan(calls.findIndex((a) => a[0] === 'run'))
  })

  it('a peer that is already on the network is fine', async () => {
    fixRandom(0)
    healthyFetch()
    spawnScript.mockImplementation((args) =>
      args[0] === 'network' && args[1] === 'connect'
        ? { status: 1, stdout: '', stderr: 'Error response from daemon: endpoint with name teros-backend already exists in network teros_ws_abc' }
        : { status: 0, stdout: 'cid\n', stderr: '' },
    )
    const backend = new DockerContainerBackend(makeConfig(PEERS))

    const info = await backend.start('mca.teros.datetime', 'mca-teros-datetime', 'tok', {
      dockerNetworks: ['teros_ws_abc'],
    })
    expect(info.status).toBe('running')
  })

  it('a peer that cannot join fails the start with the reason, before docker run', async () => {
    fixRandom(0)
    healthyFetch()
    spawnScript.mockImplementation((args) =>
      args[0] === 'network' && args[1] === 'connect'
        ? { status: 1, stdout: '', stderr: 'Error response from daemon: No such container: teros-backend' }
        : { status: 0, stdout: 'cid\n', stderr: '' },
    )
    const backend = new DockerContainerBackend(makeConfig(PEERS))

    await expect(
      backend.start('mca.teros.datetime', 'mca-teros-datetime', 'tok', { dockerNetworks: ['teros_ws_abc'] }),
    ).rejects.toThrow('could not connect teros-backend to teros_ws_abc: Error response from daemon: No such container: teros-backend')
    expect(runArgs()).toBeUndefined()
  })

  it('without peer names (backend on the host, pm2) nothing is connected', async () => {
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig())

    await backend.start('mca.teros.datetime', 'mca-teros-datetime', 'tok', { dockerNetworks: ['teros_ws_abc'] })

    expect(dockerCalls().some((a) => a[0] === 'network' && a[1] === 'connect')).toBe(false)
  })
})

describe('one Teros among others on the same Docker (TEROS_INSTALL)', () => {
  const saved = process.env.TEROS_INSTALL
  afterEach(() => {
    if (saved === undefined) delete process.env.TEROS_INSTALL
    else process.env.TEROS_INSTALL = saved
  })

  it('without TEROS_INSTALL (pm2 cloud) nothing is labelled, the runtime image keeps its name and orphans are matched by name only', async () => {
    delete process.env.TEROS_INSTALL
    fixRandom(0)
    healthyFetch()
    const backend = new DockerContainerBackend(makeConfig({ dockerImage: 'teros/mca-runtime' }))
    await backend.start('mca.teros.bash', 'mca-teros-bash', 'tok')
    const run = runArgs()!
    expect(run).not.toContain('--label')
    expect(run[run.length - 1]).toBe('teros/mca-runtime')
    spawnMock.mockClear()
    spawnScript.mockImplementation(() => ({ status: 0, stdout: '' }))
    await backend.cleanupOrphans()
    expect(dockerCalls()[0]).toEqual(['ps', '-a', '--filter', 'name=^mca-', '--format', '{{.Names}}'])
  })

  it('labels the app container with its install and runs the install\'s own runtime image', async () => {
    process.env.TEROS_INSTALL = 'teros-2'
    fixRandom(0)
    healthyFetch()
    spawnScript.mockImplementation((args) =>
      args[0] === 'container' ? { status: 1, stderr: 'No such container' } : { status: 0, stdout: 'cid\n' },
    )
    const backend = new DockerContainerBackend(makeConfig({ dockerImage: 'teros/mca-runtime' }))
    await backend.start('mca.teros.bash', 'teros-2-mca-teros-bash', 'tok', { image: 'teros/mca-runtime-bash:latest' })
    const run = runArgs()!
    expect(run.slice(0, 6)).toEqual(['run', '-d', '--name', 'teros-2-mca-teros-bash', '--label', 'ai.teros.install=teros-2'])
    expect(run[run.length - 1]).toBe('teros-2/mca-runtime-bash:latest')
  })

  it('never removes a same-named container that another install or program owns', async () => {
    process.env.TEROS_INSTALL = 'teros-2'
    spawnScript.mockImplementation((args) =>
      args[0] === 'container' ? { status: 0, stdout: '\n' } : { status: 0, stdout: 'cid\n' },
    )
    const backend = new DockerContainerBackend(makeConfig())
    await expect(backend.start('mca.teros.bash', 'mca-teros-bash', 'tok')).rejects.toThrow('is not part of this Teros')
    await backend.stop('mca-teros-bash')
    expect(dockerCalls().filter((a) => a[0] === 'rm' || a[0] === 'run')).toEqual([])
  })

  it('cleanupOrphans only lists this install\'s app containers', async () => {
    process.env.TEROS_INSTALL = 'teros-2'
    spawnScript.mockImplementation(() => ({ status: 0, stdout: '' }))
    await new DockerContainerBackend(makeConfig()).cleanupOrphans()
    expect(dockerCalls()[0]).toEqual([
      'ps', '-a', '--filter', 'name=^teros-2-mca-', '--filter', 'label=ai.teros.install=teros-2', '--format', '{{.Names}}',
    ])
  })
})
