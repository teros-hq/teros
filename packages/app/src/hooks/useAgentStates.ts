/**
 * The live state of each agent, derived from its open channels:
 *   needs    one of its channels waits for you (externalActionRequested)
 *   working  one of its channels is typing
 *   idle     neither
 * "Needs you" wins over "working": it is the one that asks for action.
 *
 * One source for every place that shows an agent's state (sidebar, Home, the
 * Agents window), so the three never disagree. Read from the chat store — no
 * subscription of its own.
 */
import { useMemo } from "react"
import { useColors, useMcaTheme } from "../components/mca/primitives/useColors"
import { useChatStore } from "../store/chatStore"

export type AgentLiveState = "needs" | "working" | "idle"

const RANK: Record<AgentLiveState, number> = { needs: 0, working: 1, idle: 2 }

/** Sort key, most urgent first. */
export function agentStateRank(state: AgentLiveState): number {
  return RANK[state]
}

export function useAgentStates(): Map<string, AgentLiveState> {
  const channels = useChatStore((s) => s.channels)
  return useMemo(() => {
    const m = new Map<string, AgentLiveState>()
    for (const ch of Object.values(channels)) {
      if (!ch.agentId) continue
      if (ch.externalActionRequested) m.set(ch.agentId, "needs")
      else if (ch.isTyping && m.get(ch.agentId) !== "needs") m.set(ch.agentId, "working")
    }
    return m
  }, [channels])
}

/** The i18n key of a state's word ("Te necesita", "Trabajando"); null when idle. */
export function agentStateKey(state: AgentLiveState): string | null {
  return state === "needs"
    ? "agentState.needsYou"
    : state === "working"
      ? "agentState.working"
      : null
}

/**
 * The colour a state is written in. DS v0.3.0: amber is "needs you" (its
 * `word` step: deeper in light, lifted in dark so a 13px word reads), accent is
 * "working".
 */
export function useAgentStateColor(): (state: AgentLiveState) => string | undefined {
  const c = useColors()
  const theme = useMcaTheme()
  return (state) =>
    state === "needs"
      ? theme === "light"
        ? "#B87708"
        : "#F5B544"
      : state === "working"
        ? c.accent
        : undefined
}
