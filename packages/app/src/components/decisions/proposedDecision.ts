import { DECISION_PROPOSE_TOOL } from "@teros/shared"
import type { DecisionRef } from "../../services/DecisionApi"
import { getShortToolName } from "../mca/primitives/utils"

const REQUESTS = "mca.teros.requests"

/**
 * The decision a `decision-propose` call created, read from its result. Those
 * asked before the tool moved to Requests have no app and keep their card.
 * @spec DECI-REQ-8, PREQ-REQ-11
 */
export function proposedDecision(tool: {
  mcaId?: string
  toolName: string
  output?: string
}): DecisionRef | null {
  const { mcaId, toolName, output } = tool
  const name = mcaId === REQUESTS ? getShortToolName(toolName) : toolName
  if (name !== DECISION_PROPOSE_TOOL || (mcaId && mcaId !== REQUESTS) || !output) return null
  try {
    const { workspaceId, decisionId } = JSON.parse(output)
    return typeof workspaceId === "string" && typeof decisionId === "string"
      ? { workspaceId, decisionId }
      : null
  } catch {
    return null
  }
}
