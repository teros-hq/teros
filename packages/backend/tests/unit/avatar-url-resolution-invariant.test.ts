/**
 * Structural invariant: avatarUrl ALWAYS resolved before reaching the frontend.
 *
 * An agent's avatar is persisted as a BARE FILENAME (`iria-avatar.jpg`).
 * `buildAvatarUrl()` (lib/avatar-url.ts) turns it into a public URL. The bug
 * (TER-605) was ASYMMETRIC: some paths resolved and others returned the raw
 * name → the frontend put it in <img src> relative to the app → 404.
 *
 * Boundaries that read the `agents` collection DIRECTLY from Mongo (admin-api,
 * mca-resources REST, agent/*): each one resolves on its own. (The board
 * domain and its resolver were retired with the unified tree, UTT-REQ-1.)
 *
 * Build-green is NOT enough (the field is an optional `string`, with no type tying
 * the resolution). This guard scans the SOURCE: reverting a fix, reintroducing the
 * manual construction with process.env, or adding a Mongo-direct exit without
 * resolving → red. Pattern: agent-usage-wiring.test.ts + scheduler parity.
 */

import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const SRC = resolve(__dirname, '../../src')
const read = (rel: string): string => readFileSync(resolve(SRC, rel), 'utf8')

/**
 * Every site MUST resolve with buildAvatarUrl. Targeted positive assertion —
 * reverting a fix to raw turns it red.
 */
const RESOLVED_OUTPUT_SITES: Array<[string, RegExp]> = [
  // Boundaries Mongo-directo arreglados en TER-607.
  ['handlers/domains/admin-api/agents.ts', /avatarUrl:\s*buildAvatarUrl\(a\.avatarUrl/],
  ['handlers/domains/admin-api/agents.ts', /avatarUrl:\s*buildAvatarUrl\(\(agent as any\)/],
  ['routes/mca-resources-handlers.ts', /avatarUrl:\s*buildAvatarUrl\(a\.avatarUrl\)/],
  ['routes/mca-resources-handlers.ts', /avatarUrl:\s*buildAvatarUrl\(agent\.avatarUrl\)/],
  // They were already fine — protection against regression from an upstream refactor.
  // The `agent.created` payload resolves the avatar in the shared helper
  // buildAgentCreatedPayload (agent/create.ts and mca-resources-handlers.ts consume it);
  // that is now the canonical resolution point for BOTH creation paths (TER-611).
  ['lib/agent-payload.ts', /avatarUrl:\s*buildAvatarUrl\(agent\.avatarUrl\)/],
  // The `agent.updated` payload resolves in buildAgentUpdatedPayload (consumed by
  // agent/update.ts and the REST upload http-upload-handler.ts); canonical point for
  // BOTH avatar mutation paths (TER-644). That is why update.ts no longer resolves
  // inline (it inherits from the helper).
  ['lib/agent-payload.ts', /avatarUrl:\s*buildAvatarUrl\(agent\.avatarUrl \|\| coreAvatarUrl\)/],
  ['handlers/domains/agent/list.ts', /avatarUrl:\s*buildAvatarUrl\(/],
  ['handlers/domains/agent/list-cores.ts', /avatarUrl:\s*buildAvatarUrl\(/],
  ['handlers/domains/agent/update-core.ts', /avatarUrl:\s*buildAvatarUrl\(/],
  ['handlers/domains/agent/create-core.ts', /avatarUrl:\s*buildAvatarUrl\(/],
  ['services/channel-manager.ts', /avatarUrl:\s*buildAvatarUrl\(agent\.avatarUrl\)/],
]

describe('avatarUrl · resolución antes del frontend (invariante estructural)', () => {
  for (const [file, pattern] of RESOLVED_OUTPUT_SITES) {
    it(`${file} resuelve con buildAvatarUrl (${pattern.source.slice(0, 40)}…)`, () => {
      expect(read(file)).toMatch(pattern)
    })
  }

  it('message-handler NO reintroduce la construcción manual con process.env.STATIC_BASE_URL', () => {
    expect(read('handlers/message-handler.ts')).not.toMatch(/process\.env\.STATIC_BASE_URL/)
  })

  /**
   * Coverage: in the files that read `agents` DIRECTLY from Mongo, NO
   * `*avatarUrl:` property may stay raw. It exempts types (`?:`/`: string`),
   * projections (`: 1`), writes (`$set`) and already resolved values.
   */
  const SCAN_FILES = [
    'handlers/domains/admin-api/agents.ts',
    'routes/mca-resources-handlers.ts',
  ]

  for (const file of SCAN_FILES) {
    it(`${file} no devuelve ninguna propiedad avatarUrl cruda`, () => {
      const offenders = read(file)
        .split('\n')
        .map((line, i) => ({ line: line.trim(), n: i + 1 }))
        .filter(({ line }) => /[Aa]vatarUrl:/.test(line)) // propiedad avatarUrl/assigneeAvatarUrl
        .filter(({ line }) => !/[Aa]vatarUrl\?:/.test(line)) // no tipo opcional
        .filter(({ line }) => !/[Aa]vatarUrl:\s*(1|string|number)\b/.test(line)) // no projection/tipo
        .filter(({ line }) => !line.includes('$set')) // no escritura a Mongo
        .filter(({ line }) => !/[Aa]vatarUrl:\s*buildAvatarUrl\(/.test(line)) // no resuelto
      expect(offenders).toEqual([])
    })
  }
})
