import type { MemberRole } from "@teros/shared"
import { create } from "zustand"
import type { WindowStatus } from "../../store/windowTabMetaStore"
import type { TerminalSession } from "./terminalSessions"
import { sessionActions } from "./terminalWindowModel"

interface SessionMarks {
  finished: Record<string, true>
}

export const useSessionMarks = create<SessionMarks>()(() => ({ finished: {} }))

export function markFinished(terminalId: string, on: boolean): void {
  useSessionMarks.setState((state) => {
    if (!!state.finished[terminalId] === on) return state
    const finished = { ...state.finished }
    if (on) finished[terminalId] = true
    else delete finished[terminalId]
    return { finished }
  })
}

export function mayUse(
  session: TerminalSession,
  me: string | undefined,
  role: MemberRole = "write",
): boolean {
  return sessionActions(session, me, role).includes("use")
}

export const AGENT_ANSWERS_MS = 5 * 60_000
export const AGENT_AWAY_MS = 60_000

export function personsOwn(session: TerminalSession): boolean {
  return (
    session.openedBy !== "agent" &&
    session.driver?.kind !== "agent" &&
    session.lastInput?.kind !== "agent" &&
    !session.watchers.some((w) => typeof w !== "string" && w.kind === "agent")
  )
}

function agentAnswers(session: TerminalSession, now: number): boolean {
  if (session.driver?.kind !== "agent") return false
  const since = Date.parse(session.agentState?.since ?? session.agentState?.at ?? "")
  if (!(now - since < AGENT_ANSWERS_MS)) return false
  const waiting = session.watchers.some((w) => typeof w !== "string" && w.kind === "agent")
  return waiting || now - (session.agentSeenAt ?? Number.NEGATIVE_INFINITY) < AGENT_AWAY_MS
}

export function isBlockedOn(
  session: TerminalSession,
  me: string | undefined,
  role: MemberRole = "write",
  now = Date.now(),
): boolean {
  if (session.agentState?.state !== "blocked" || !mayUse(session, me, role)) return false
  return !agentAnswers(session, now)
}

export function isAskedToUse(
  session: TerminalSession,
  me: string | undefined,
  role: MemberRole = "write",
): boolean {
  return !!session.wheelRequest && sessionActions(session, me, role).includes("control")
}

export function sessionStatus(
  session: TerminalSession,
  me: string | undefined,
  role: MemberRole = "write",
  finished: Record<string, true> = useSessionMarks.getState().finished,
): WindowStatus | null {
  if (isAskedToUse(session, me, role) || isBlockedOn(session, me, role)) return "needs-you"
  const state = session.agentState?.state
  if (state === "working") return "working"
  if (state === "done" && finished[session.terminalId]) return "finished"
  return null
}
