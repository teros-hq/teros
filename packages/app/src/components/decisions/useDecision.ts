/**
 * A decision as the person sees it, kept up to date: answered in one place, it
 * changes in all (DECI-REQ-8).
 */
import type { DecisionCard } from "@teros/shared"
import { useCallback, useEffect, useState } from "react"
import type { DecisionRef } from "../../services/DecisionApi"
import { getTerosClient } from "../../services/terosClientSingleton"

/** @spec DECI-REQ-8 */
export function useDecision({ workspaceId, decisionId }: DecisionRef) {
  const [decision, setDecision] = useState<DecisionCard | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      const result = await getTerosClient().decision.get({ workspaceId, decisionId })
      setDecision(result.decision)
      setFailed(false)
    } catch (e) {
      console.error("[decisions] could not load", decisionId, e)
      setFailed(true)
    }
  }, [workspaceId, decisionId])

  useEffect(() => {
    const client = getTerosClient()
    const onChanged = (event: unknown) => {
      if ((event as DecisionRef).decisionId === decisionId) void load()
    }
    void load()
    client.on("decision.changed", onChanged)
    // What changed while the connection was down is read again.
    client.on("connected", load)
    return () => {
      client.off("decision.changed", onChanged)
      client.off("connected", load)
    }
  }, [decisionId, load])

  return { decision, setDecision, failed, reload: load }
}

/** The open questions a task waits for. @spec DECI-REQ-8 */
export function useTaskDecisions(
  workspaceId: string | undefined,
  nodeId: string | undefined,
  waiting: boolean,
) {
  const [decisions, setDecisions] = useState<DecisionCard[]>([])
  useEffect(() => {
    if (!workspaceId || !nodeId || !waiting) {
      setDecisions([])
      return
    }
    const client = getTerosClient()
    let gone = false
    const load = async () => {
      try {
        const result = await client.decision.list({ workspaceId, nodeId, status: ["proposed"] })
        if (!gone) setDecisions(result.decisions)
      } catch (e) {
        console.error("[decisions] could not load those of the task", nodeId, e)
      }
    }
    void load()
    client.on("decision.changed", load)
    return () => {
      gone = true
      client.off("decision.changed", load)
    }
  }, [workspaceId, nodeId, waiting])
  return decisions
}
