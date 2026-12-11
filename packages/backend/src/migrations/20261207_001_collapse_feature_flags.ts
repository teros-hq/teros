/**
 * Migration: drop retired feature flags and turn Teros Guard on.
 *
 * The registry sync never deletes documents and never rewrites a stored
 * `defaultValue`, so a removed flag would linger as an unknown key and the
 * Guard's stored default would keep shadowing the new registry default of
 * true. This deletes the retired keys and sets `tools.teros-guard` to true.
 *
 * `teros.fallback` was already gone from the registry (TPROV-NFR-2); the
 * document is an orphan. Failover itself stays in the Teros provider config.
 *
 * Idempotent: deleteMany / updateMany on exact keys.
 *
 * @spec FFC-REQ-5
 * @spec FFC-REQ-9
 */
import type { Db } from 'mongodb'
import type { Migration } from './types.js'

const REMOVED = [
  'tools.execution-proxy',
  'tools.flat-toolcalls',
  'tools.user-forms',
  'tools.parallel-execution',
  'core.agent',
  'core.super-agent',
  'observability.latitude-export',
  'observability.latitude-export-content',
  'observability.latitude-scores',
  'files.max-size-mb',
  'onboarding.flow',
  'teros.fallback',
]

const migration: Migration = {
  description:
    'Drop retired feature flags and set tools.teros-guard defaultValue to true',

  async up(db: Db): Promise<void> {
    const filter = { key: { $in: REMOVED } }
    const flags = await db.collection('feature_flags').deleteMany(filter)
    const overrides = await db.collection('feature_flag_overrides').deleteMany(filter)
    const audit = await db.collection('feature_flag_audit_log').deleteMany(filter)
    const guard = await db.collection('feature_flags').updateMany(
      { key: 'tools.teros-guard' },
      { $set: { defaultValue: true } },
    )
    console.log(
      `[20261207_001] removed ${flags.deletedCount} flag(s), ${overrides.deletedCount} override(s), ${audit.deletedCount} audit row(s); set tools.teros-guard default on ${guard.modifiedCount} doc(s)`,
    )
  },

  // No down: the keys no longer exist in code, and the Guard default is the
  // intended production value.
}

export default migration
