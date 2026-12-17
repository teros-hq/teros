/**
 * App rules — the `agentInstructions` an app ships with in its manifest, as the
 * `<app_rules>` blocks of the prompt of the agents that have the app.
 */

import { reportedMcaId } from '@teros/shared'
import type { McpCatalogEntry, ResolvedApp } from '../types/database'
import { escapePromptBlockAttr, neutralizePromptTags } from './prompt-safety'

/** Said once, when the prompt carries both an app's rules and instructions people wrote. */
export const APP_INSTRUCTIONS_WIN =
  'Where <app_instructions> and <app_rules> disagree, follow <app_instructions>.'

type CatalogRules = Pick<McpCatalogEntry, 'mcaId' | 'name' | 'agentInstructions'>

/**
 * One block per app, however many times it is installed. The replacement of a moved
 * MCA has a catalog entry without the rules: they are read from the MCA's.
 *
 * @spec MINS-REQ-2, MINS-REQ-4
 */
export async function renderAppRules(
  apps: ResolvedApp[],
  catalogOf: (mcaId: string) => Promise<CatalogRules | null>,
): Promise<string> {
  const seen = new Set<string>()
  let blocks = ''
  for (const { mca } of apps) {
    if (!mca) continue
    const mcaId = reportedMcaId(mca.mcaId)
    if (seen.has(mcaId)) continue
    seen.add(mcaId)
    const entry = mcaId === mca.mcaId ? mca : await catalogOf(mcaId)
    if (!entry?.agentInstructions) continue
    blocks += `\n\n<app_rules app="${escapePromptBlockAttr(entry.name)}" mca="${escapePromptBlockAttr(mcaId)}">\n${neutralizePromptTags(entry.agentInstructions)}\n</app_rules>`
  }
  return blocks
}
