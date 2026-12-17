/**
 * The apps an app needs installed beside it, as its manifest declares them.
 *
 * @spec APPDEP-REQ-1
 */

import { z } from 'zod';

export const DEPENDENCY_ID_REGEX = /^(mca|app)\.[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

export const AppDependencyDeclarationSchema = z.union([
  z.string().regex(DEPENDENCY_ID_REGEX, 'Dependency must be a valid app id'),
  z
    .object({
      appId: z.string().regex(DEPENDENCY_ID_REGEX, 'Dependency must be a valid app id'),
      reason: z.string().trim().min(1).max(200).optional(),
      optional: z.boolean().optional(),
    })
    .strict(),
]);

export type AppDependencyDeclaration = z.infer<typeof AppDependencyDeclarationSchema>;

export interface AppDependency {
  appId: string;
  reason?: string;
  optional?: boolean;
}

/** @spec APPDEP-REQ-1 */
export function normalizeDependencies(list: readonly AppDependencyDeclaration[] | undefined): AppDependency[] {
  const out = new Map<string, AppDependency>();
  for (const item of list ?? []) {
    const dep: AppDependency =
      typeof item === 'string'
        ? { appId: item }
        : { appId: item.appId, ...(item.reason ? { reason: item.reason } : {}), ...(item.optional ? { optional: true } : {}) };
    if (!out.has(dep.appId)) out.set(dep.appId, dep);
  }
  return [...out.values()];
}

export interface AgentAppRequirementLike {
  name?: unknown;
  tools?: unknown;
  suggest?: unknown;
  optional?: unknown;
}

/** @spec APPDEP-REQ-1 */
export function dependenciesFromRequirements(appId: string, requires: unknown): AppDependency[] {
  const list = Array.isArray(requires) ? (requires as AgentAppRequirementLike[]) : [];
  const byApp = new Map<string, { names: string[]; optional: boolean }>();
  for (const r of list) {
    if (!r || typeof r.suggest !== 'string' || !DEPENDENCY_ID_REGEX.test(r.suggest) || r.suggest === appId) continue;
    const entry = byApp.get(r.suggest) ?? { names: [], optional: true };
    if (typeof r.name === 'string' && r.name !== '') entry.names.push(r.name);
    if (r.optional !== true) entry.optional = false;
    byApp.set(r.suggest, entry);
  }
  return [...byApp.entries()].map(([target, { names, optional }]) => ({
    appId: target,
    ...(names.length ? { reason: `Gives it: ${names.join(', ')}` } : {}),
    ...(optional ? { optional: true } : {}),
  }));
}
