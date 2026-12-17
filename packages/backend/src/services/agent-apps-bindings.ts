/**
 * Bindings of Station apps, as a person sets them in Teros.
 *
 * An Agent App may require tools of another App (`requires` in its manifest,
 * agentapps INTENT). A Binding names the one installation that fulfils a
 * requirement. It is strict: Teros never picks, suggests as chosen, or
 * replaces a target by itself. A Binding whose target is gone stays and is
 * reported as broken, and the Station refuses its calls with the reason.
 *
 * @spec AASTN-REQ-13
 * @spec AASTN-REQ-15
 */

import type { Db } from 'mongodb';

/** The collection the Teros Station reads its Bindings from (`mongo-binding-store.ts`). */
export const BINDINGS_COLLECTION = 'agent_apps_bindings';

export const PREFLIGHT_COLLECTION = 'agent_apps_preflight';

export function stationDataDb(db: Db, stationDatabase: string | undefined): Db {
  return stationDatabase ? db.client.db(stationDatabase) : db
}

export async function stationDatabaseProblem(db: Db, stationDatabase: string | undefined): Promise<string | undefined> {
  if (!stationDatabase) return undefined
  try {
    await db.client
      .db(stationDatabase)
      .collection<{ _id: string; at: Date }>(PREFLIGHT_COLLECTION)
      .updateOne({ _id: 'teros' }, { $set: { at: new Date() } }, { upsert: true })
    return undefined
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const reason = message.split(/ to execute command|\s*\{/)[0].trim().slice(0, 160)
    return `Teros cannot write the Station database "${stationDatabase}" (${reason}). Give the Mongo user readWrite on it: run scripts/security/mongo-create-users.sh in the Teros folder`
  }
}

/** One entry of a manifest's `requires`. */
export interface AppRequirement {
  name: string;
  tools: string[];
  optional: boolean;
  /** The App id the author suggests. Shown to the person; never bound by itself. */
  suggest?: string;
}

/** Why a Binding cannot work. The first four are the Station's own reasons (INTENT-REQ-3). */
export type BindingProblem =
  | 'target_missing'
  | 'target_other_workspace'
  | 'target_not_served'
  | 'target_lacks_tools';

export interface BindingTarget {
  appId: string;
  name: string;
  mcaId: string;
}

export interface RequirementView extends AppRequirement {
  /** The catalog name of the suggested app, to show people instead of its id. */
  suggestName?: string;
  binding: { targetAppId: string; target: BindingTarget | null; problem: BindingProblem | null } | null;
  /** The installations a person may choose. Never chosen for them. */
  candidates: BindingTarget[];
}

/** What the bindings need from the Agent Apps bridge. */
export interface BindingSource {
  /** The requirements an installed app declares; null when no Station serves it for this user. */
  getAppRequirements(appId: string, userId?: string): Promise<AppRequirement[] | null>;
  /** The id of the Station that serves the installation, as that Station states it. */
  stationIdOf(appId: string): Promise<string>;
  servesApp(mcaId: string): boolean;
  getStaticToolsForMca(mcaId: string): Array<{ name: string }>;
}

export interface BindableApp {
  appId: string;
  mcaId: string;
  name: string;
  ownerId: string;
  status?: string;
}

/** The `requires` of a manifest, without entries that name nothing. */
export function requirementsOf(manifest: Record<string, unknown> | null): AppRequirement[] {
  const list = Array.isArray(manifest?.requires) ? (manifest.requires as Array<Record<string, unknown>>) : [];
  return list
    .filter((r) => r && typeof r.name === 'string' && r.name !== '')
    .map((r) => ({
      name: r.name as string,
      tools: Array.isArray(r.tools) ? r.tools.filter((t): t is string => typeof t === 'string') : [],
      optional: r.optional === true,
      ...(typeof r.suggest === 'string' ? { suggest: r.suggest } : {}),
    }));
}

/** Why `target` cannot fulfil `requirement` for an app of `workspaceId`; null when it can. */
export function targetProblem(
  requirement: AppRequirement,
  workspaceId: string,
  target: BindableApp | null,
  source: Pick<BindingSource, 'servesApp' | 'getStaticToolsForMca'>,
): BindingProblem | null {
  if (!target || (target.status && target.status !== 'active')) return 'target_missing';
  if (target.ownerId !== workspaceId) return 'target_other_workspace';
  if (!source.servesApp(target.mcaId)) return 'target_not_served';
  const offered = new Set(source.getStaticToolsForMca(target.mcaId).map((t) => t.name));
  return requirement.tools.every((t) => offered.has(t)) ? null : 'target_lacks_tools';
}

/** Teros's side of the Bindings: the Station reads what this writes. */
export class AgentAppBindings {
  constructor(private readonly db: Db) {}

  private get collection() {
    return this.db.collection(BINDINGS_COLLECTION);
  }

  /** The bound target of each requirement of an installation. */
  async of(stationId: string, installationId: string): Promise<Map<string, string>> {
    const docs = await this.collection.find({ stationId, installationId }).toArray();
    return new Map(docs.map((d) => [d.bindingName as string, d.targetInstallationId as string]));
  }

  /** Bind one requirement to one installation. Returns once it is stored. */
  async set(stationId: string, installationId: string, bindingName: string, targetInstallationId: string) {
    const key = { stationId, installationId, bindingName };
    await this.collection.replaceOne(
      key,
      { ...key, targetInstallationId, boundAt: new Date().toISOString() },
      { upsert: true },
    );
  }

  async remove(installationId: string, bindingName: string): Promise<boolean> {
    const { deletedCount } = await this.collection.deleteMany({ installationId, bindingName });
    return deletedCount > 0;
  }
}
