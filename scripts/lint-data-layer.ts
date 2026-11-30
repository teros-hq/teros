#!/usr/bin/env bun
/**
 * GOV-1 (plan step 26): no raw `.collection(` outside the data layer.
 *
 * The rule is a Biome GritQL plugin — grit/no-raw-collection.grit, wired in
 * biome.json under `overrides` — so it is scoped to packages/backend/src/**
 * minus db/, migrations/ and *.test.ts: the same carve-outs the ratchet test
 * (packages/backend/tests/unit/db-collections-ratchet.test.ts) makes.
 *
 * Why this script instead of `biome lint` on its own:
 *
 *   1. In Biome 2.4.12 a plugin cannot emit `severity = warning` (it fails to
 *      compile), so every plugin diagnostic is an ERROR and `biome lint` always
 *      exits 1 while violations exist. A bare `biome lint` gate would be red
 *      from day one and teach everyone to ignore it.
 *   2. The repo carries thousands of unrelated style diagnostics. `biome check .`
 *      is not a gate and must not become one. This script counts the plugin's
 *      diagnostics and ignores every other category.
 *
 * So it is a ratchet: the count may shrink — lower BASELINE in the same commit —
 * but never grow. That is the whole point, because the ratchet test next door
 * only ever grew.
 *
 * Why 722 here and 717 in the ratchet test — the two count different things.
 * The plugin parses the AST; the test greps text. Measured per file:
 *   +6  generic calls with nested `>` — `collection<{ a: Array<{ b: C }> }>(`.
 *       The test's regex is `<[^>]*>`, which stops at the first `>`, so it
 *       cannot see them (list-event-topics, automate/_validation,
 *       models/automate, mca-connection-manager, event-catalog-drift).
 *   +2  real calls the test missed: handlers/domains/artifact/get.ts and list.ts.
 *   -2  two `db.collection(...)` inside an example COMMENT in
 *       services/deletion-log-service.ts — the test counts that prose as calls,
 *       the AST does not.
 * 717 + 6 + 2 - 2 = 722. The plugin is not stricter, it is more exact.
 *
 * Both numbers coexist until the migration is done. When you migrate a file,
 * lower BOTH: BASELINE here and RAW_CALLS_BASELINE in the ratchet test.
 */

import { existsSync } from 'node:fs'
import { $ } from 'bun'

/**
 * Raw `.collection(` calls outside the data layer, counted by the plugin.
 * Lower it whenever you migrate a file. Raising it needs a written reason in
 * the commit message and a note here — same rule as the ratchet test.
 */
// History: 722 at introduction (2026-11-15).
// 722 -> 718 the same day: src/auth/api-tokens.ts moved its four raw calls to
// COLLECTIONS + collection<T>(). That is the point of the pin — it must move
// down, not just stay green.
const BASELINE = 718

const TARGET = 'packages/backend/src'

/**
 * Biome that understands GritQL plugins (2.4.x). Pinned: the plugin syntax is
 * young and 2.3 does not compile `or { ... } where { ... }` the same way.
 */
const BIOME_VERSION = '2.4.12'

// Prefer the repo's own install; fall back to an on-demand fetch so the script
// also works on a bare checkout (CI installs nothing else for this job).
const local = existsSync('./node_modules/.bin/biome')
const biome = local ? './node_modules/.bin/biome' : `bunx @biomejs/biome@${BIOME_VERSION}`

const result = local
  ? await $`${biome} lint ${TARGET} --max-diagnostics=none --reporter=json`.quiet().nothrow()
  : await $`bunx @biomejs/biome@${BIOME_VERSION} lint ${TARGET} --max-diagnostics=none --reporter=json`
      .quiet()
      .nothrow()

const stdout = result.stdout.toString()
let parsed: unknown
try {
  parsed = JSON.parse(stdout)
} catch {
  console.error('lint:data-layer — could not parse Biome\u2019s JSON output')
  console.error(result.stderr.toString().slice(0, 2000))
  console.error(stdout.slice(0, 2000))
  process.exit(2)
}

type Diag = { category?: string; location?: { path?: unknown } }
const all = ((parsed as { diagnostics?: Diag[] }).diagnostics ?? []) as Diag[]
const plugin = all.filter((d) => d.category === 'plugin')
const count = plugin.length

if (count === 0) {
  console.error('lint:data-layer — the plugin reported 0 diagnostics, which is not')
  console.error('a result we trust: either the data layer is fully migrated (then')
  console.error('retire this ratchet) or the plugin stopped matching silently.')
  console.error('Check grit/no-raw-collection.grit before believing a zero.')
  process.exit(2)
}

function pathOf(d: Diag): string {
  const p = d.location?.path
  if (typeof p === 'string') return p
  const canonical = (p as { canonical?: string } | undefined)?.canonical
  return canonical ?? '(unknown)'
}

if (count > BASELINE) {
  const byFile = new Map<string, number>()
  for (const d of plugin) {
    const key = pathOf(d)
    byFile.set(key, (byFile.get(key) ?? 0) + 1)
  }
  const offenders = [...byFile.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)

  console.error(
    `\nlint:data-layer FAILED — ${count} raw .collection( calls outside the data layer; ` +
      `baseline is ${BASELINE} (+${count - BASELINE}).\n`,
  )
  console.error('Worst files:')
  for (const [file, n] of offenders) console.error(`  ${String(n).padStart(4)}  ${file}`)
  console.error('\nTake collection names from COLLECTIONS and handles from collection<T>():')
  console.error("  import { COLLECTIONS, collection } from '../../db'")
  console.error('  await collection<User>(db, COLLECTIONS.users).findOne({ userId })')
  console.error('\nScope: packages/backend/src/** minus db/, migrations/ and *.test.ts.')
  console.error('If a new call is truly unavoidable, say why in the commit and note it')
  console.error('next to BASELINE — do not raise it quietly.')
  process.exit(1)
}

if (count < BASELINE) {
  console.error(`\nlint:data-layer — ${count} raw calls, baseline is ${BASELINE}.`)
  console.error('It went down, which is the right direction. Lower BASELINE in')
  console.error(`scripts/lint-data-layer.ts to ${count} in this same commit so the`)
  console.error('gain is kept (and lower RAW_CALLS_BASELINE in the ratchet test too).\n')
  process.exit(0)
}

console.log(
  `lint:data-layer ok — ${count} raw .collection( calls outside the data layer, ` +
    `baseline ${BASELINE} (no change).`,
)
