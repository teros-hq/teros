/**
 * App dependencies (APPDEP): the manifest field, the resolver and Company OS.
 * Spec: docs/specs/mca/app-dependencies.md
 */
import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  AppDependencyDeclarationSchema,
  dependenciesFromRequirements,
  MCAManifestSchema,
  normalizeDependencies,
} from '@teros/shared'
import {
  catalogDependencies,
  type DependencyCatalogEntry,
  DependencyError,
  type DependencyPorts,
  installPlanned,
  planDependencies,
} from '../../src/services/app-dependencies'

function ports(catalog: DependencyCatalogEntry[], installed: Record<string, string> = {}, refuse: string[] = []) {
  const created: string[] = []
  const p: DependencyPorts = {
    catalog: async (id) => catalog.find((c) => c.mcaId === id) ?? null,
    assertInstallable: async (entry) => {
      if (refuse.includes(entry.mcaId)) throw new Error('MCA is not available')
    },
    installedIn: async (_ws, id) => (installed[id] ? { appId: installed[id] } : null),
    install: async (_ws, id) => {
      created.push(id)
      installed[id] = `app_${id}`
      return { appId: `app_${id}` }
    },
  }
  return { p, created }
}

const entry = (mcaId: string, dependencies: string[] = [], reasons: Record<string, string> = {}) => ({
  mcaId,
  name: mcaId.toUpperCase(),
  dependencies,
  dependencyReasons: reasons,
})

describe('APPDEP-REQ-1 — the manifest declares dependencies', () => {
  it('[APPDEP-AC-1] accepts an id or { appId, reason }, normalizes and deduplicates them, refuses a bad id', () => {
    expect(AppDependencyDeclarationSchema.safeParse('mca.teros.bash').success).toBe(true)
    expect(AppDependencyDeclarationSchema.safeParse({ appId: 'mca.teros.core', reason: 'people' }).success).toBe(true)
    expect(AppDependencyDeclarationSchema.safeParse('not-an-app').success).toBe(false)
    expect(AppDependencyDeclarationSchema.safeParse({ appId: 'mca.x', extra: 1 }).success).toBe(false)
    expect(MCAManifestSchema.shape.dependencies.safeParse([{ appId: 'mca.teros.core', reason: 'people' }]).success).toBe(true)
    expect(normalizeDependencies(['mca.teros.bash', { appId: 'mca.teros.core', reason: 'people' }, 'mca.teros.bash'])).toEqual([
      { appId: 'mca.teros.bash' },
      { appId: 'mca.teros.core', reason: 'people' },
    ])
    expect(catalogDependencies(normalizeDependencies(['mca.a', { appId: 'mca.b', reason: 'why', optional: true }]))).toEqual({
      dependencies: ['mca.a', 'mca.b'],
      dependencyReasons: { 'mca.b': 'why' },
      optionalDependencies: ['mca.b'],
    })
  })

  it('[APPDEP-AC-1] an Agent App depends on the apps its requirements suggest, optional only when every requirement is', () => {
    const requires = [
      { name: 'agents', tools: ['list-agents'], suggest: 'app.teros.core', optional: true },
      { name: 'work', tools: ['list-work'], suggest: 'app.teros.core' },
      { name: 'greet', tools: ['wave'], suggest: 'app.wave', optional: true },
      { name: 'mail', tools: ['send'] },
      { name: 'self', tools: ['x'], suggest: 'app.company-os' },
      { name: 'hello', tools: ['greet'], suggest: 'app.hello' },
    ]
    expect(dependenciesFromRequirements('app.company-os', requires)).toEqual([
      { appId: 'app.teros.core', reason: 'Gives it: agents, work' },
      { appId: 'app.wave', reason: 'Gives it: greet', optional: true },
      { appId: 'app.hello', reason: 'Gives it: hello' },
    ])
    expect(dependenciesFromRequirements('app.x', undefined)).toEqual([])
  })
})

describe('APPDEP-REQ-2 — one resolver plans every install', () => {
  it('[APPDEP-AC-2] plans a chain deepest first, a present app as present, a shared one once', async () => {
    const { p } = ports(
      [entry('mca.a', ['mca.b', 'mca.d'], { 'mca.b': 'needs b' }), entry('mca.b', ['mca.c', 'mca.d']), entry('mca.c'), entry('mca.d')],
      { 'mca.d': 'app_d_old' },
    )
    const plan = await planDependencies(p, 'mca.a', 'work_a', 'user')
    expect(plan).toEqual([
      { mcaId: 'mca.c', name: 'MCA.C', requiredBy: 'MCA.B', action: 'install' },
      { mcaId: 'mca.d', name: 'MCA.D', requiredBy: 'MCA.B', appId: 'app_d_old', action: 'present' },
      { mcaId: 'mca.b', name: 'MCA.B', reason: 'needs b', requiredBy: 'MCA.A', action: 'install' },
    ])
  })

  it('[APPDEP-AC-2] installs what the plan lacks, in order, and keeps what is there', async () => {
    const { p, created } = ports([entry('mca.a', ['mca.b']), entry('mca.b', ['mca.c']), entry('mca.c')], { 'mca.c': 'app_c' })
    const done = await installPlanned(p, await planDependencies(p, 'mca.a', 'w', 'u'), 'w', 'u')
    expect(created).toEqual(['mca.b'])
    expect(done.map((d) => [d.mcaId, d.appId, d.action])).toEqual([
      ['mca.c', 'app_c', 'present'],
      ['mca.b', 'app_mca.b', 'install'],
    ])
  })

  it('[APPDEP-AC-2] refuses a circle, a missing app and an unavailable one, naming the chain', async () => {
    const refused = async (p: DependencyPorts) => {
      try {
        await planDependencies(p, 'mca.a', 'w', 'u')
      } catch (e) {
        return e instanceof DependencyError ? [e.code, e.path.join('>')] : ['other', String(e)]
      }
      return ['planned']
    }
    expect(await refused(ports([entry('mca.a', ['mca.b']), entry('mca.b', ['mca.a'])]).p)).toEqual([
      'DEPENDENCY_CYCLE',
      'mca.a>mca.b>mca.a',
    ])
    expect(await refused(ports([entry('mca.a', ['mca.b']), entry('mca.b', ['mca.gone'])]).p)).toEqual([
      'DEPENDENCY_MISSING',
      'mca.a>mca.b>mca.gone',
    ])
    const unavailable = ports([entry('mca.a', ['mca.b']), entry('mca.b')], {}, ['mca.b'])
    expect(await refused(unavailable.p)).toEqual(['DEPENDENCY_UNAVAILABLE', 'mca.a>mca.b'])
    expect(unavailable.created).toEqual([])
    const present = ports([entry('mca.a', ['mca.b']), entry('mca.b')], { 'mca.b': 'app_b' }, ['mca.b'])
    expect(await refused(present.p)).toEqual(['planned'])
  })

  it('[APPDEP-AC-2] skips an optional app that is missing or unavailable, says why, and installs the rest', async () => {
    const { p, created } = ports(
      [{ ...entry('mca.a', ['mca.gone', 'mca.b', 'mca.c']), optionalDependencies: ['mca.gone', 'mca.b', 'mca.c'] }, entry('mca.b'), entry('mca.c')],
      {},
      ['mca.b'],
    )
    const plan = await planDependencies(p, 'mca.a', 'w', 'u')
    expect(plan.map((d) => [d.mcaId, d.action, d.optional, d.skipReason])).toEqual([
      ['mca.gone', 'skip', true, 'not in this Teros catalog'],
      ['mca.b', 'skip', true, 'MCA is not available'],
      ['mca.c', 'install', true, undefined],
    ])
    const done = await installPlanned(p, plan, 'w', 'u')
    expect(created).toEqual(['mca.c'])
    expect(done.map((d) => d.mcaId)).toEqual(['mca.c'])
  })
})

describe('APPDEP-REQ-6 — Company OS needs Teros Core', () => {
  it('[APPDEP-AC-7] the vendored Company OS manifest depends on app.teros.core, as optional', () => {
    const require = createRequire(stationPackageJson())
    const manifest = JSON.parse(readFileSync(require.resolve('@agentapps/app.company-os/agentapp.json'), 'utf8'))
    expect(dependenciesFromRequirements(manifest.id, manifest.requires).map((d) => [d.appId, d.optional])).toEqual([
      ['app.teros.core', true],
    ])
  })
})

function stationPackageJson(): string {
  return new URL('../../../agent-apps-station/package.json', import.meta.url).pathname
}
