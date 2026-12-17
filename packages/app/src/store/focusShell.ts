/**
 * The windows of Focus mode: one main window and at most one panel on its
 * right. Pure functions over the tiling store's state, so every screen keeps
 * calling `openWindow` and the store decides where it goes.
 *
 * @spec FOCUS-REQ-6 @spec FOCUS-REQ-7
 */
import type { ContainerNode, Desktop, LayoutNode, TilingWindow } from "./tilingStore"

/** The frame the app shows. @spec FOCUS-REQ-1 */
export type InterfaceMode = "focus" | "advanced"

export interface FocusState {
  desktops: Desktop[]
  windows: Record<string, TilingWindow>
  nextId: number
}

/** What is looked at next to something else: files and live views. @spec FOCUS-REQ-6 */
const PANEL_TYPES = new Set([
  "file-viewer",
  "markdown-viewer",
  "code-editor",
  "file-browser",
  "browser",
  "browserbase-live-view",
  "terminal",
])

const MAIN = "focus_main"
const PANEL = "focus_panel"
const MAX_HISTORY = 50

const leaves = (node: LayoutNode | null): ContainerNode[] =>
  !node ? [] : node.type === "container" ? [node] : [...leaves(node.first), ...leaves(node.second)]

/** The window in each place. */
export function focusWindows(state: Pick<FocusState, "desktops" | "windows">): {
  main: TilingWindow | null
  panel: TilingWindow | null
} {
  const [main, panel] = leaves(state.desktops[0]?.layout ?? null).map((c) => state.windows[c.activeWindowId ?? ""])
  return { main: main ?? null, panel: panel ?? null }
}

function arrange(
  state: FocusState,
  main: TilingWindow,
  panel: TilingWindow | null,
  focus: "main" | "panel",
): FocusState & { activeDesktopIndex: 0; layout: LayoutNode; activeContainerId: string } {
  const pane = (id: string, w: TilingWindow): ContainerNode => ({
    type: "container",
    id,
    windowIds: [w.id],
    activeWindowId: w.id,
  })
  const layout: LayoutNode = panel
    ? { type: "split", id: "focus_split", direction: "horizontal", ratio: 0.5, first: pane(MAIN, main), second: pane(PANEL, panel) }
    : pane(MAIN, main)
  const windows: Record<string, TilingWindow> = { [main.id]: { ...main, containerId: MAIN, desktopIndex: 0 } }
  if (panel) windows[panel.id] = { ...panel, containerId: PANEL, desktopIndex: 0 }
  const activeContainerId = focus === "panel" && panel ? PANEL : MAIN
  return {
    desktops: [{ id: "desktop_0", layout, activeContainerId }],
    windows,
    nextId: state.nextId,
    activeDesktopIndex: 0,
    layout,
    activeContainerId,
  }
}

const sameProps = (a: Record<string, any>, b: Record<string, any>) =>
  [...Object.keys(a), ...Object.keys(b)].every((key) => a[key] === b[key])

function fresh(state: FocusState, type: string, props: Record<string, any>): TilingWindow {
  const id = `win_${state.nextId++}_${Math.random().toString(36).slice(2, 6)}`
  return { id, type, props, containerId: "", desktopIndex: 0, hasNotification: false, history: [{ type, props }], historyIndex: 0 }
}

/**
 * The window shows something else and remembers what it showed. Its current
 * entry is written again first: a draft that became a conversation has new
 * props, and Back has to return to the conversation.
 */
function show(w: TilingWindow, type: string, props: Record<string, any>): TilingWindow {
  const seen = [...w.history.slice(0, w.historyIndex), { type: w.type, props: w.props }]
  const history = [...seen, { type, props }].slice(-MAX_HISTORY)
  return { ...w, type, props, history, historyIndex: history.length - 1, hasNotification: false, notificationCount: 0 }
}

/**
 * Open a window in its place. `isUnsaved` windows are never replaced: a panel
 * with unsaved changes stays until the person closes it.
 * @spec FOCUS-REQ-6
 */
export function openInFocus(
  current: FocusState,
  type: string,
  props: Record<string, any>,
  home: Record<string, any>,
  isUnsaved: (windowId: string) => boolean,
): { state: ReturnType<typeof arrange>; windowId: string } {
  const state = { ...current }
  const { main, panel } = focusWindows(state)
  const shown = (w: TilingWindow | null) => !!w && w.type === type && sameProps(w.props, props)
  const held = panel && isUnsaved(panel.id) ? panel : null

  if (PANEL_TYPES.has(type)) {
    const base = main ?? fresh(state, "home", home)
    const next = held ?? (shown(panel) ? panel! : panel ? show(panel, type, props) : fresh(state, type, props))
    return { state: arrange(state, base, next, "panel"), windowId: next.id }
  }
  if (main && shown(main)) return { state: arrange(state, main, panel, "main"), windowId: main.id }
  const next = main ? show(main, type, props) : fresh(state, type, props)
  return { state: arrange(state, next, held, "main"), windowId: next.id }
}

/**
 * Close a window: the panel goes away; the main window goes back, or Home.
 * @spec FOCUS-REQ-7
 */
export function closeInFocus(current: FocusState, windowId: string, home: Record<string, any>): ReturnType<typeof arrange> | null {
  const { main, panel } = focusWindows(current)
  if (!main) return null
  if (panel?.id === windowId) return arrange(current, main, null, "main")
  if (main.id !== windowId) return null
  const past = main.history.slice(0, main.historyIndex)
  const entry = past.at(-1) ?? { type: "home", props: home }
  const history = past.length ? past : [entry]
  return arrange(current, { ...main, ...entry, history, historyIndex: history.length - 1 }, panel, "main")
}
