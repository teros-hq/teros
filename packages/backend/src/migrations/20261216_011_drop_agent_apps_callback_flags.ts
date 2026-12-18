/**
 * Migration: drop the retired Agent Apps callback flags.
 *
 * `agent-apps.legacy-callback-routes`, `agent-apps.announce-requires-token`,
 * `agent-apps.mca-callback-token-scope` and
 * `agent-apps.storage-requires-installation` left the registry: the legacy
 * callback and announce routes are gone, MCA callbacks are always bound to
 * their token's app, and storage always needs an installation. Removes their
 * documents, overrides and audit rows.
 *
 * @spec AAHOST-REQ-13
 */
import type { Db } from 'mongodb'
import type { Migration } from './types.js'

export const RETIRED_KEYS = [
  'agent-apps.legacy-callback-routes',
  'agent-apps.announce-requires-token',
  'agent-apps.mca-callback-token-scope',
  'agent-apps.storage-requires-installation',
]

const migration: Migration = {
  description: 'Drop the retired Agent Apps callback feature flags (definition, overrides, audit log)',

  async up(db: Db): Promise<void> {
    for (const key of RETIRED_KEYS) {
      const flags = await db.collection('feature_flags').deleteMany({ key })
      const overrides = await db.collection('feature_flag_overrides').deleteMany({ key })
      const audit = await db.collection('feature_flag_audit_log').deleteMany({ key })
      console.log(
        `[20261216_011] removed ${key}: ${flags.deletedCount} flag, ${overrides.deletedCount} override(s), ${audit.deletedCount} audit row(s)`,
      )
    }
  },
}

export default migration
