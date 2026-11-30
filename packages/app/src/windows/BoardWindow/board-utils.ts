// ============================================================================
// BOARD UTILITIES
// ============================================================================

export const COLUMN_COLORS: Record<string, string> = {
  // The OS prototype's column tints: grey · mint · amber · red · violet · green
  backlog: "#968FA7",
  todo: "#00D1A3",
  in_progress: "#F59E0B",
  blocked: "#EF4444",
  review: "#6F27FF",
  done: "#1CA24D",
}

export function getColumnColor(slug: string): string {
  return COLUMN_COLORS[slug] || "#968FA7"
}

// ============================================================================
// DEPENDENCY HIGHLIGHT
// ============================================================================

/**
 * The highlight state for a task when another task is hovered/selected.
 *
 * - 'will-unblock'   → this task depends on the hovered task AND completing
 *                      the hovered task would fully unblock it (no other pending deps).
 * - 'still-blocked'  → this task depends on the hovered task BUT has other
 *                      pending dependencies, so it would still be blocked.
 * - null             → no highlight (task does not depend on the hovered task).
 */
export type DependencyHighlight = "will-unblock" | "still-blocked" | null

// ============================================================================
// WORKSPACE MEMBERS — Unified assignee types (agents + humans)
// ============================================================================

/** Distinguishes agent (AI) from human (workspace owner / invited members). */
export type MemberType = "agent" | "human"

/**
 * Unified entry in the agentMap — represents anyone who can be assigned a task.
 * The `type` field is optional for backward compatibility with code that
 * constructs plain `{ name, avatarUrl }` objects.
 */
export interface AgentMapEntry {
  name: string
  avatarUrl?: string
  /** 'agent' for AI agents, 'human' for workspace owner and invited members. */
  type?: MemberType
  /** Optional role label (e.g. 'owner', 'member') — for future invited members. */
  role?: string
}

/** Convenience type alias — the agentMap is a record of AgentMapEntry. */
export type AgentMap = Record<string, AgentMapEntry>

/**
 * Avatar border colors for distinguishing humans from agents:
 *   - HUMAN_BORDER (teal) for humans (workspace owner, invited members)
 *   - AGENT_BORDER (indigo) for AI agents
 */
export const HUMAN_BORDER_COLOR = "#14B8A6"
export const AGENT_BORDER_COLOR = "#5E6AD2"

/**
 * Returns the avatar border color for a given member ID + optional type.
 * Falls back to ID-prefix detection (agent_ vs user_) when type is not set,
 * maintaining backward compatibility with entries that don't carry `type`.
 */
export function getAvatarBorderColor(memberId: string, type?: MemberType): string {
  if (type === "human") return HUMAN_BORDER_COLOR
  if (type === "agent") return AGENT_BORDER_COLOR
  // Fallback: infer from ID prefix
  return memberId.startsWith("agent_") ? AGENT_BORDER_COLOR : HUMAN_BORDER_COLOR
}

/**
 * Returns the member type for a given ID, using ID-prefix detection.
 * `agent_` prefix → 'agent', `user_` prefix (or anything else) → 'human'.
 */
export function inferMemberType(memberId: string): MemberType {
  return memberId.startsWith("agent_") ? "agent" : "human"
}
