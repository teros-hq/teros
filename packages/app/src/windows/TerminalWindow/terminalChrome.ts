import type { TFunction } from "i18next"
import type {
  WindowFace,
  WindowMenuEntry,
  WindowTabIcon,
  WindowTabMark,
} from "../../store/windowChromeStore"
import { sessionLabel, type TerminalSession } from "./terminalSessions"
import { agentDisplayName, busyTypist, firstName } from "./sessionText"
import type { ToolbarState } from "./terminalWindowModel"

export interface TerminalMenuActions {
  goToSession: () => void
  rename: () => void
  openNew: () => void
  openToSide: () => void
  end: () => void
  toggleOptionMeta?: () => void
}

export interface TerminalMenuOptions {
  me?: string
  mac: boolean
  optionIsMeta?: boolean
  statusLine?: string
  now?: number
}

export function shortcutLabel(key: string, mac: boolean): string {
  return mac ? `⌘⇧${key}` : `Ctrl+Shift+Alt+${key}`
}

export function othersIn(session: TerminalSession, me: string | undefined): WindowFace[] {
  const seen = new Set<string>()
  const faces: WindowFace[] = []
  for (const w of session.watchers ?? []) {
    const face: WindowFace =
      typeof w === "string"
        ? { id: w, name: "?" }
        : { id: w.id, name: w.name, imageUrl: w.avatarUrl, agent: w.kind === "agent" }
    if (!face.id || face.id === me || seen.has(face.id)) continue
    seen.add(face.id)
    faces.push(face)
  }
  return faces
}

export function terminalTabIcon(
  session: TerminalSession,
  state: ToolbarState,
  t: TFunction,
): WindowTabIcon | null {
  const d = session.driver
  if (d?.kind === "agent") {
    const name = agentDisplayName(d)
    return {
      icon: "robot",
      tone: "accent",
      pulse: true,
      tooltip: t("terminal.window.someoneTypes", { defaultValue: "{{name}} is typing", name }),
    }
  }
  if (!state.consent) return null
  return {
    icon: "robot",
    tone: "accent",
    tooltip: t("terminal.window.agentOnHint", {
      defaultValue: "Agent on: agents can see and type here",
    }),
  }
}

export function terminalTabMarks(
  session: TerminalSession,
  me: string | undefined,
  t: TFunction,
): WindowTabMark[] {
  const others = othersIn(session, me)
  if (others.length === 0) return []
  return [
    {
      id: "people",
      icon: "users",
      count: others.length,
      label: t("terminal.window.hereNow", {
        defaultValue: "Here now: {{names}}",
        names: others.map((o) => firstName(o.name) || "?").join(", "),
      }),
    },
  ]
}

export function agentReason(
  session: TerminalSession,
  state: ToolbarState,
  t: TFunction,
  options: Pick<TerminalMenuOptions, "me" | "now">,
): string | undefined {
  if (state.canToggle) return undefined
  const busy = busyTypist(session, options.me, options.now)
  if (!busy) return undefined
  return t("terminal.window.agentBusy", {
    defaultValue: "{{name}} typed here in the last minute",
    name: firstName(busy.name) || "?",
  })
}

export function newTerminalEntries(
  t: TFunction,
  actions: Pick<TerminalMenuActions, "goToSession" | "openNew">,
  mac: boolean,
): WindowMenuEntry[] {
  return [
    {
      id: "go-session",
      icon: "magnifying-glass",
      label: t("terminal.window.goToSession", { defaultValue: "Go to session…" }),
      shortcut: shortcutLabel("O", mac),
      onPress: actions.goToSession,
    },
    {
      id: "new",
      icon: "plus",
      label: t("terminal.window.newTerminal", { defaultValue: "New terminal" }),
      onPress: actions.openNew,
    },
  ]
}

export function terminalMenu(
  session: TerminalSession,
  state: ToolbarState,
  t: TFunction,
  actions: TerminalMenuActions,
  options: TerminalMenuOptions,
): WindowMenuEntry[] {
  const [goTo, newTerminal] = newTerminalEntries(t, actions, options.mac)
  const entries: Array<WindowMenuEntry | null> = [
    goTo,
    state.canManage
      ? {
          id: "rename",
          icon: "pencil-simple-line",
          label: t("terminal.window.rename", { defaultValue: "Rename" }),
          onPress: actions.rename,
        }
      : null,
    newTerminal,
    {
      id: "new-side",
      icon: "columns",
      label: t("terminal.window.openToSide", { defaultValue: "New terminal to the side" }),
      onPress: actions.openToSide,
    },
    actions.toggleOptionMeta
      ? {
          id: "option-meta",
          icon: "option",
          label: t("terminal.optionMeta", { defaultValue: "Option key as Meta (Alt)" }),
          checked: options.optionIsMeta === true,
          trailing: options.optionIsMeta
            ? t("terminal.window.on", { defaultValue: "On" })
            : undefined,
          onPress: actions.toggleOptionMeta,
        }
      : null,
    state.canManage
      ? {
          id: "end",
          icon: "x",
          danger: true,
          separated: true,
          label: t("terminal.window.endSession", { defaultValue: "End session" }),
          trailing: options.statusLine || undefined,
          onPress: actions.end,
        }
      : null,
  ]
  return entries.filter((entry): entry is WindowMenuEntry => entry !== null)
}

export function terminalClosed(
  session: TerminalSession,
  t: TFunction,
  note: (text: string) => void,
): void {
  note(
    t("terminal.window.keepsRunning", {
      defaultValue: "{{name}} keeps running",
      name: sessionLabel(session),
    }),
  )
}
