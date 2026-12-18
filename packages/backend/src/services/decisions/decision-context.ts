/**
 * The decisions in force, as every agent of the workspace reads them at the
 * start of each turn (DECI-REQ-6).
 */
import { neutralizePromptTags } from "../prompt-safety"
import type { DecisionRecord } from "./decision-record"
import type { DecisionService } from "./decision-service"

/** About 1,500 tokens. @spec DECI-REQ-6 */
export const MAX_DECISIONS_CONTEXT = 6000
/** More than these never fit in the limit. */
const MOST = 100

/** @spec DECI-REQ-6 */
export function renderDecisions(
  decisions: DecisionRecord[],
  total: number,
  topicNames: Map<string, string>,
): string {
  if (!decisions.length) return ""
  const lines: string[] = []
  let size = 0
  for (const d of decisions) {
    const topic = d.topicId ? ` [${topicNames.get(d.topicId)}]` : ""
    const line = neutralizePromptTags(
      `- ${d.decisionId}${topic} ${d.question} → ${d.answer?.decided}`,
    ).replace(/\s+/g, " ")
    if (size + line.length > MAX_DECISIONS_CONTEXT) break
    lines.push(line)
    size += line.length + 1
  }
  const left = total - lines.length
  const more = left > 0 ? `\n${left} older ones are not shown: read them with decision-list.` : ""
  return `\n\n<decisions_in_force>\nWhat was decided in this workspace. Work under it; do not ask it again. decision-read gives the reason of one. To change one, propose a decision that replaces it.\n${lines.join("\n")}${more}\n</decisions_in_force>`
}

/** @spec DECI-REQ-6 */
export async function decisionsContext(
  service: DecisionService,
  workspaceId: string,
): Promise<string> {
  const { decisions, total } = await service.inForce(workspaceId, MOST)
  if (!decisions.length) return ""
  const topics = await service.topics(workspaceId)
  return renderDecisions(decisions, total, new Map(topics.map((t) => [t.topicId, t.name])))
}
