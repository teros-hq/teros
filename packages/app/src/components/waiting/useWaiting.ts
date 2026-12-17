/**
 * The list of what waits for the person: what the server works out plus the
 * terminals, which the app already watches (WAIT-REQ-1).
 */
import { sortWaiting, type WaitingItem } from "@teros/shared"
import { useMemo } from "react"
import { sessionLabel } from "../../windows/TerminalWindow/terminalSessions"
import { needSince, type TerminalNeed, terminalNeedKey } from "../needsYou/terminalNeeds"
import { useTerminalNeeds } from "../needsYou/useTerminalNeeds"
import { useServerCounts, useWaitingFeed } from "./waitingStore"

export type WaitingRow =
  | WaitingItem
  | {
      kind: "terminal"
      id: string
      workspaceId: string
      agent: null
      since: number
      stopped: true
      /** The name of the session. */
      title: string
      need: TerminalNeed
    }

const terminalRow = (need: TerminalNeed): WaitingRow => ({
  kind: "terminal",
  id: `terminal:${terminalNeedKey(need)}`,
  workspaceId: need.workspaceId,
  agent: null,
  since: needSince(need),
  stopped: true,
  title: sessionLabel(need.session),
  need,
})

/** @spec WAIT-REQ-1, WAIT-REQ-2 */
export function useWaiting(workspaceId: string | null | undefined) {
  const { items, failed } = useWaitingFeed(workspaceId)
  const needs = useTerminalNeeds()
  const rows = useMemo(
    () =>
      sortWaiting<WaitingRow>([
        ...(items ?? []),
        ...needs.filter((n) => n.workspaceId === workspaceId).map(terminalRow),
      ]),
    [items, needs, workspaceId],
  )
  return { rows, loaded: items !== null, failed }
}

/** How many things wait in each workspace of the person. @spec WAIT-REQ-8 */
export function useWaitingCounts(): Record<string, number> {
  const counts = useServerCounts()
  const needs = useTerminalNeeds()
  return useMemo(() => {
    const all = { ...counts }
    for (const n of needs) all[n.workspaceId] = (all[n.workspaceId] ?? 0) + 1
    return all
  }, [counts, needs])
}
