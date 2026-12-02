/**
 * Third-party MCA prefix (spec docs/specs/20261130_third-party-mca-prefix.md, MPR-REQ-2):
 * the three MCAs for third-party services that carried the `mca.teros.` prefix
 * move to `mca.<service>`. Idempotent; `down` restores the ids.
 *
 *   apps.mcaId                                  old → new (name, appId, grants untouched)
 *   agents.enabledSystemApps[] / disabledSystemApps[]   old → new, once
 *   mca_tool_health.mcaId, tool_executions.mcaId        old → new
 *   workspaces.settings.terosGuard.apps[]       old → new, once
 *   mca_catalog { mcaId: old }                  deleted — sync-mcas recreates it
 *                                               from the renamed manifest
 */

import type { Db } from 'mongodb'
import { renameIn } from './20261104_001_rename_browser_mca.js'
import type { Migration } from './types.js'

/** @spec MPR-REQ-2 */
export const THIRD_PARTY_MCA_RENAMES: ReadonlyArray<{ from: string; to: string }> = [
  { from: 'mca.teros.granola', to: 'mca.granola' },
  { from: 'mca.teros.holded', to: 'mca.holded' },
  { from: 'mca.teros.onepassword', to: 'mca.onepassword' },
]

const GUARD_APPS = 'settings.terosGuard.apps'

async function renameInGuardLists(db: Db, from: string, to: string): Promise<void> {
  const workspaces = db.collection('workspaces')
  // Workspaces that already watch `to` just lose `from`; the rest get `from` replaced.
  await workspaces.updateMany({ [GUARD_APPS]: { $all: [from, to] } }, { $pull: { [GUARD_APPS]: from } } as never)
  await workspaces.updateMany({ [GUARD_APPS]: from }, { $set: { [`${GUARD_APPS}.$`]: to } })
}

async function renameEverywhere(db: Db, from: string, to: string): Promise<void> {
  await renameIn(db, from, to)
  await renameInGuardLists(db, from, to)
}

/**
 * Apply the three renames (idempotent). Used by the migration and by sync-mcas,
 * which must run it before deleting orphaned apps (MPR-REQ-3).
 * @spec MPR-REQ-2
 * @spec MPR-REQ-3
 */
export async function applyThirdPartyMcaRenames(db: Db): Promise<void> {
  for (const { from, to } of THIRD_PARTY_MCA_RENAMES) await renameEverywhere(db, from, to)
}

const migration: Migration = {
  description:
    'Third-party MCA prefix (MPR): mca.teros.granola/holded/onepassword → mca.granola/holded/onepassword in apps, agent toggles, tool health and executions, Teros Guard lists; old catalog entries dropped for sync-mcas to recreate',

  async up(db: Db): Promise<void> {
    await applyThirdPartyMcaRenames(db)
    await db.collection('mca_catalog').deleteMany({ mcaId: { $in: THIRD_PARTY_MCA_RENAMES.map((r) => r.from) } })
  },

  async down(db: Db): Promise<void> {
    for (const { from, to } of THIRD_PARTY_MCA_RENAMES) await renameEverywhere(db, to, from)
    // The catalog entries are recreated by sync-mcas from whichever manifests are checked out.
    await db.collection('mca_catalog').deleteMany({ mcaId: { $in: THIRD_PARTY_MCA_RENAMES.map((r) => r.to) } })
  },
}

export default migration
