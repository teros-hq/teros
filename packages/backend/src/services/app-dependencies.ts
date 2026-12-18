/**
 * App dependencies: what an app needs installed beside it in its workspace.
 * One resolver plans every install (transitive, cycles and unavailable apps
 * refused before anything is written), installs what is missing, and tells
 * who depends on an app before it is removed.
 *
 * @spec APPDEP-REQ-2
 * @spec APPDEP-REQ-3
 * @spec APPDEP-REQ-5
 * @spec APPDEP-REQ-6
 * @spec APPDEP-REQ-7
 */

import { type AppDependency, dependenciesFromRequirements } from '@teros/shared'
import type { Db } from 'mongodb'
import { config } from '../config'
import { COLLECTIONS, collection } from '../db'
import { AgentAppBindings, type BindableApp, type BindingSource, stationDataDb, targetProblem } from './agent-apps-bindings'
import { currentStationAccess } from './station-access'

export interface CatalogDependencies {
  dependencies: string[]
  dependencyReasons: Record<string, string>
  optionalDependencies: string[]
}

export function catalogDependencies(list: AppDependency[]): CatalogDependencies {
  return {
    dependencies: list.map((d) => d.appId),
    dependencyReasons: Object.fromEntries(list.filter((d) => d.reason).map((d) => [d.appId, d.reason as string])),
    optionalDependencies: list.filter((d) => d.optional).map((d) => d.appId),
  }
}

export async function recordStationDependencies(
  db: Db,
  appId: string,
  readManifest: () => Promise<Record<string, unknown> | null>,
): Promise<void> {
  try {
    const manifest = await readManifest()
    if (!manifest) return
    await collection(db, COLLECTIONS.mcaCatalog).updateOne({ mcaId: appId }, { $set: catalogDependencies(dependenciesFromRequirements(appId, manifest.requires)) })
  } catch (err) {
    console.warn(`[AgentApps] Could not read what ${appId} depends on: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export type DependencyErrorCode = 'DEPENDENCY_CYCLE' | 'DEPENDENCY_MISSING' | 'DEPENDENCY_UNAVAILABLE'

export class DependencyError extends Error {
  constructor(
    readonly code: DependencyErrorCode,
    message: string,
    readonly path: string[],
  ) {
    super(message)
    this.name = 'DependencyError'
  }
}

export interface DependencyCatalogEntry {
  mcaId: string
  name?: string
  dependencies?: string[]
  dependencyReasons?: Record<string, string>
  optionalDependencies?: string[]
  availability?: { enabled?: boolean; role?: string }
}

export interface DependencyPorts {
  catalog(mcaId: string): Promise<DependencyCatalogEntry | null>
  assertInstallable(entry: DependencyCatalogEntry, userId: string): Promise<void>
  installedIn(workspaceId: string, mcaId: string, userId: string): Promise<{ appId: string } | null>
  install(workspaceId: string, mcaId: string, userId: string): Promise<{ appId: string }>
  link?(appId: string, userId: string): Promise<LinkedRequirement[]>
}

export interface LinkedRequirement {
  requirement: string
  targetAppId: string
  targetName: string
}

export interface PlannedDependency {
  mcaId: string
  name: string
  reason?: string
  requiredBy: string
  appId?: string
  optional?: boolean
  action: 'install' | 'present' | 'skip'
  skipReason?: string
}

export interface InstalledDependency extends PlannedDependency {
  appId: string
}

const nameOf = (entry: DependencyCatalogEntry | null, mcaId: string) => entry?.name ?? mcaId

export async function planDependencies(
  ports: DependencyPorts,
  mcaId: string,
  workspaceId: string,
  userId: string,
): Promise<PlannedDependency[]> {
  const root = await ports.catalog(mcaId)
  const planned = new Map<string, PlannedDependency>()

  async function visit(entry: DependencyCatalogEntry, path: string[]): Promise<void> {
    for (const depId of entry.dependencies ?? []) {
      if (path.includes(depId)) {
        const cycle = [...path.slice(path.indexOf(depId)), depId]
        throw new DependencyError('DEPENDENCY_CYCLE', `These apps depend on each other in a circle: ${cycle.join(' → ')}`, cycle)
      }
      if (planned.has(depId)) continue
      const dep = await ports.catalog(depId)
      const chain = [...path, depId]
      const optional = entry.optionalDependencies?.includes(depId) ?? false
      const base = {
        mcaId: depId,
        name: nameOf(dep, depId),
        ...(entry.dependencyReasons?.[depId] ? { reason: entry.dependencyReasons[depId] } : {}),
        requiredBy: nameOf(entry, entry.mcaId),
        ...(optional ? { optional: true } : {}),
      }
      if (!dep && optional) {
        planned.set(depId, { ...base, action: 'skip', skipReason: 'not in this Teros catalog' })
        continue
      }
      if (!dep) {
        throw new DependencyError(
          'DEPENDENCY_MISSING',
          `${nameOf(entry, entry.mcaId)} needs ${depId}, which is not in this Teros catalog`,
          chain,
        )
      }
      const present = await ports.installedIn(workspaceId, depId, userId)
      if (!present) {
        try {
          await ports.assertInstallable(dep, userId)
        } catch (err) {
          if (optional) {
            planned.set(depId, { ...base, action: 'skip', skipReason: err instanceof Error ? err.message : String(err) })
            continue
          }
          throw new DependencyError(
            'DEPENDENCY_UNAVAILABLE',
            `${nameOf(entry, entry.mcaId)} needs ${nameOf(dep, depId)}, which cannot be installed: ${err instanceof Error ? err.message : String(err)}`,
            chain,
          )
        }
      }
      await visit(dep, chain)
      planned.set(depId, { ...base, ...(present ? { appId: present.appId } : {}), action: present ? 'present' : 'install' })
    }
  }

  await visit(root ?? { mcaId }, [mcaId])
  return [...planned.values()]
}

export async function installPlanned(
  ports: DependencyPorts,
  plan: PlannedDependency[],
  workspaceId: string,
  userId: string,
): Promise<InstalledDependency[]> {
  const done: InstalledDependency[] = []
  for (const step of plan) {
    if (step.action === 'skip') continue
    if (step.action === 'present' && step.appId) {
      done.push({ ...step, appId: step.appId })
      continue
    }
    const present = await ports.installedIn(workspaceId, step.mcaId, userId)
    const appId = present?.appId ?? (await ports.install(workspaceId, step.mcaId, userId)).appId
    done.push({ ...step, appId, action: present ? 'present' : 'install' })
  }
  return done
}

interface AppRow {
  appId: string
  mcaId: string
  name?: string
  ownerId: string
  scope?: string
  installedBy?: string
  createdAt?: string
}

export function visibleTo(app: Pick<AppRow, 'scope' | 'installedBy'>, userId: string): boolean {
  return app.scope !== 'personal' || app.installedBy === userId
}

export async function installationOf(
  db: Db,
  workspaceId: string,
  mcaId: string,
  userId: string,
): Promise<{ appId: string } | null> {
  const rows = (await collection(db, COLLECTIONS.apps)
    .find({ ownerId: workspaceId, mcaId, status: 'active' })
    .sort({ createdAt: 1 })
    .toArray()) as unknown as AppRow[]
  const found = rows.find((r) => visibleTo(r, userId))
  return found ? { appId: found.appId } : null
}

export interface McaServiceForDependencies {
  getMcaFromCatalog(mcaId: string): Promise<unknown>
  assertInstallable(mca: { availability?: { enabled?: boolean; role?: string } }, userId: string): Promise<void>
  createWorkspaceApp(workspaceId: string, mcaId: string, name: string, userId: string): Promise<{ appId: string }>
}

export function dependencyPorts(db: Db, mcaService: McaServiceForDependencies): DependencyPorts {
  return {
    catalog: async (mcaId) => (await mcaService.getMcaFromCatalog(mcaId)) as DependencyCatalogEntry | null,
    assertInstallable: (entry, userId) => mcaService.assertInstallable(entry, userId),
    installedIn: (workspaceId, mcaId, userId) => installationOf(db, workspaceId, mcaId, userId),
    install: (workspaceId, mcaId, userId) => mcaService.createWorkspaceApp(workspaceId, mcaId, '', userId),
    link: (appId, userId) => linkSuggested(db, appId, userId),
  }
}

export interface Dependent {
  appId: string
  name: string
  mcaId: string
}

export async function dependentsOf(db: Db, app: { appId: string; mcaId: string; ownerId: string }): Promise<Dependent[]> {
  const others = await collection(db, COLLECTIONS.apps)
    .countDocuments({ ownerId: app.ownerId, mcaId: app.mcaId, status: 'active', appId: { $ne: app.appId } })
  if (others > 0) return []
  const needing = await collection(db, COLLECTIONS.mcaCatalog)
    .find({ dependencies: app.mcaId }, { projection: { mcaId: 1 } })
    .toArray()
  if (needing.length === 0) return []
  const rows = (await collection(db, COLLECTIONS.apps)
    .find({ ownerId: app.ownerId, status: 'active', mcaId: { $in: needing.map((n) => n.mcaId as string) } })
    .toArray()) as unknown as AppRow[]
  return rows.map((r) => ({ appId: r.appId, name: r.name ?? r.mcaId, mcaId: r.mcaId }))
}

export async function installWithDependencies<T>(
  ports: DependencyPorts,
  target: { mcaId: string; workspaceId: string; userId: string },
  installMain: () => Promise<T>,
): Promise<{ app: T; dependencies: InstalledDependency[]; skipped: PlannedDependency[]; linked: LinkedRequirement[] }> {
  const plan = await planDependencies(ports, target.mcaId, target.workspaceId, target.userId)
  const dependencies = await installPlanned(ports, plan, target.workspaceId, target.userId)
  const app = await installMain()
  const appId = (app as { appId?: unknown } | null)?.appId
  const linked = ports.link && typeof appId === 'string' ? await ports.link(appId, target.userId) : []
  return { app, dependencies, skipped: plan.filter((p) => p.action === 'skip'), linked }
}

export async function linkSuggested(
  db: Db,
  appId: string,
  userId: string,
  stationDatabase: string | undefined = config.agentApps.stationDatabase,
): Promise<LinkedRequirement[]> {
  const access = currentStationAccess() as Partial<BindingSource> | null
  if (!access?.getAppRequirements || !access.stationIdOf) return []
  const source = access as BindingSource
  try {
    const app = (await collection(db, COLLECTIONS.apps).findOne({ appId })) as unknown as BindableApp | null
    const requirements = app ? await source.getAppRequirements(appId, userId) : null
    if (!app || !requirements?.some((r) => r.suggest)) return []
    const bindings = new AgentAppBindings(stationDataDb(db, stationDatabase))
    const stationId = await source.stationIdOf(appId)
    const bound = await bindings.of(stationId, appId)
    const rows = (await collection(db, COLLECTIONS.apps)
      .find({ ownerId: app.ownerId, status: 'active', appId: { $ne: appId } })
      .toArray()) as unknown as (BindableApp & AppRow)[]
    const visible = rows.filter((r) => visibleTo(r, userId))
    const linked: LinkedRequirement[] = []
    for (const requirement of requirements) {
      if (!requirement.suggest || bound.has(requirement.name)) continue
      const candidates = visible.filter((r) => targetProblem(requirement, app.ownerId, r, source) === null)
      if (candidates.length !== 1 || candidates[0].mcaId !== requirement.suggest) continue
      await bindings.set(stationId, appId, requirement.name, candidates[0].appId)
      linked.push({ requirement: requirement.name, targetAppId: candidates[0].appId, targetName: candidates[0].name ?? candidates[0].mcaId })
    }
    return linked
  } catch (err) {
    console.warn(`[AppDependencies] Could not link what ${appId} requires: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

export async function catalogDependentsOf(db: Db, mcaId: string): Promise<Dependent[]> {
  const needing = await collection(db, COLLECTIONS.mcaCatalog)
    .find({ dependencies: mcaId }, { projection: { mcaId: 1 } })
    .toArray()
  if (needing.length === 0) return []
  const rows = (await collection(db, COLLECTIONS.apps)
    .find({ status: 'active', mcaId: { $in: needing.map((n) => n.mcaId as string) } })
    .toArray()) as unknown as AppRow[]
  return rows.map((r) => ({ appId: r.appId, name: r.name ?? r.mcaId, mcaId: r.mcaId }))
}

export function dependentsMessage(subject: string, dependents: Dependent[]): string {
  return `${dependents.map((d) => d.name).join(', ')} ${dependents.length === 1 ? 'needs' : 'need'} ${subject}`
}
