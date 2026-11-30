import {
  type AccessAction,
  actionsFor,
  type MemberRole,
  TERMINAL_SESSION_POLICY,
  terminalSessionThing,
} from "@teros/shared"
import { agentControlOf, someoneElseTyping, type Typist, typistOf } from "./sessionText"
import { defaultTitle } from "./terminalLayout"
import { newTerminalId, type TerminalSession } from "./terminalSessions"

export interface TerminalWindowState {
  workspaceId?: string
  terminalId?: string
  pendingCreate?: boolean
}

export function nextWindowProps(
  props: TerminalWindowState,
  workspaceId: string,
): { workspaceId: string; terminalId: string; pendingCreate: true } | null {
  if (props.terminalId || !workspaceId) return null
  return { workspaceId, terminalId: newTerminalId(), pendingCreate: true }
}

export function createPayloadOf(input: {
  terminalId: string
  appId: string
  mcaId: string | null
  sessions: readonly TerminalSession[]
  cwd?: string
}) {
  return {
    terminalId: input.terminalId,
    appId: input.appId,
    mcaId: input.mcaId,
    cols: 120,
    rows: 36,
    title: defaultTitle(input.sessions),
    cwd: input.cwd,
    subscribe: false,
  }
}

export function opensOnPicker(props: {
  terminalId?: string
  initialCwd?: string
  [other: string]: unknown
}): boolean {
  return !props.terminalId && !props.initialCwd
}

export function pickerTarget(
  windows: Record<string, { id: string; type: string; props?: Record<string, any> }>,
  windowId: string,
  terminalId: string,
): { focus: string } | { attach: string } {
  const other = Object.values(windows).find(
    (w) => w.id !== windowId && w.type === "terminal" && w.props?.terminalId === terminalId,
  )
  return other ? { focus: other.id } : { attach: terminalId }
}

export function sessionActions(
  session: TerminalSession,
  me: string | undefined,
  role: MemberRole = "write",
): AccessAction[] {
  if (!me) return []
  const workspaceId = session.ownerWorkspaceId ?? ""
  return actionsFor(
    { kind: "member", userId: me, workspaceId, role },
    terminalSessionThing(session, workspaceId),
    TERMINAL_SESSION_POLICY,
  )
}

export type SessionGroupKey = "people" | "agents"

export interface SessionRow {
  session: TerminalSession
  open: boolean
  desktop?: string
}

export function sessionsElsewhere(
  windows: Record<
    string,
    { id: string; type: string; desktopIndex?: number; props?: Record<string, any> }
  >,
  floats: Record<string, unknown> | undefined,
  desktops: ReadonlyArray<{ name?: string }>,
  activeDesktopIndex: number,
  t: (key: string, options: Record<string, unknown>) => string,
): Map<string, string> {
  const out = new Map<string, string>()
  for (const w of Object.values(windows)) {
    const terminalId = w.props?.terminalId
    if (w.type !== "terminal" || typeof terminalId !== "string") continue
    if (floats?.[w.id] || typeof w.desktopIndex !== "number") continue
    if (w.desktopIndex === activeDesktopIndex) continue
    out.set(
      terminalId,
      desktops[w.desktopIndex]?.name ||
        t("terminal.window.desktopN", { defaultValue: "Desktop {{n}}", n: w.desktopIndex + 1 }),
    )
  }
  return out
}

export interface SessionGroup {
  key: SessionGroupKey
  rows: SessionRow[]
}

function groupOf(session: TerminalSession): SessionGroupKey {
  return session.openedBy === "agent" || (session.createdBy ?? "").startsWith("agent:")
    ? "agents"
    : "people"
}

const GROUP_ORDER: readonly SessionGroupKey[] = ["people", "agents"]

export function sessionGroups(
  sessions: readonly TerminalSession[],
  openIds: ReadonlySet<string>,
  elsewhere?: ReadonlyMap<string, string>,
): SessionGroup[] {
  const rows: Record<SessionGroupKey, SessionRow[]> = { people: [], agents: [] }
  for (const session of sessions)
    rows[groupOf(session)].push({
      session,
      open: openIds.has(session.terminalId),
      desktop: elsewhere?.get(session.terminalId),
    })
  return GROUP_ORDER.map((key) => ({ key, rows: rows[key] })).filter(
    (group) => group.rows.length > 0,
  )
}

export interface ToolbarState {
  consent: boolean
  canToggle: boolean
  canManage: boolean
  typist: Typist
}

export function toolbarOf(
  session: TerminalSession,
  me: string | undefined,
  role: MemberRole = "write",
  now: number = Date.now(),
): ToolbarState {
  const actions = sessionActions(session, me, role)
  return {
    consent: agentControlOf(session),
    canToggle: actions.includes("control") && !someoneElseTyping(session, me, now),
    canManage: actions.includes("manage"),
    typist: typistOf(session, me),
  }
}
