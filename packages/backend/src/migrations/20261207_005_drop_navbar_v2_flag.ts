/**
 * Migration: drop the leftover `navbar_v2` feature flag.
 *
 * The flag left the registry (the navbar no longer switches on it), but
 * registry sync did not delete documents. Cloud `listFlags` returns every
 * `feature_flags` document, so the stale row still appears in the admin UI.
 * Production still has `navbar_v2=true`. This removes the flag, its overrides,
 * and its audit rows.
 *
 * Idempotent: deleteMany on an exact key.
 *
 * @spec FFUI-REQ-1
 */
import type { Db } from 'mongodb'
import type { Migration } from './types.js'

const KEY = 'navbar_v2'

const migration: Migration = {
  description: 'Drop the retired navbar_v2 feature flag (definition, overrides, audit log)',

  async up(db: Db): Promise<void> {
    const flags = await db.collection('feature_flags').deleteMany({ key: KEY })
    const overrides = await db.collection('feature_flag_overrides').deleteMany({ key: KEY })
    const audit = await db.collection('feature_flag_audit_log').deleteMany({ key: KEY })
    console.log(
      `[20261207_005] removed navbar_v2: ${flags.deletedCount} flag, ${overrides.deletedCount} override(s), ${audit.deletedCount} audit row(s)`,
    )
  },

  // No down: the flag no longer exists in code, so re-creating the document
  // would only resurrect an unknown key.
}

export default migration
