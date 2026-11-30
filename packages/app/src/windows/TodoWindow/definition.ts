/**
 * Tasks window (TASKW) — one window that shows a scope (the workspace, a
 * project or a section) through a view. Uses the mca.teros.todo-list MCA for
 * data operations. Task details open in a panel inside it, or pinned as their
 * own `todo-node` tabs (node/definition.ts).
 */

import { ListTodo } from "@tamagui/lucide-icons"
import i18n from "../../i18n"
import type { WindowTypeDefinition } from "../../services/windowRegistry"
import { lazyWithRetry } from "../../lib/lazyWithRetry"
import type { TasksView } from "./scope/scopeModel"
import { scopeName } from "./scope/scopeNames"
const TodoWindowContent = lazyWithRetry(() =>
  import("./TodoWindowContent").then((m) => ({ default: m.TodoWindowContent })),
)
const TodoWidget = lazyWithRetry(() => import("./widget/TodoWidget").then((m) => ({ default: m.TodoWidget })))

export interface TodoWindowProps {
  /** Pre-selected workspace ID (optional, falls back to active workspace) */
  workspaceId?: string
  /** Resolved appId for the mca.teros.todo-list instance (set after backend lookup) */
  appId?: string
  /**
   * The scope shown: a project or group node id; absent = the workspace.
   * A pin of this tab captures it (NAV-REQ-20) and a focused pin is bound to
   * this workspace (NAV-REQ-21).
   * @spec TASKW-REQ-1
   */
  scopeId?: string
  /** The view of the scope; absent = the scope's opening view (TASKW-REQ-3). @spec TASKW-REQ-2 */
  view?: TasksView
  /**
   * A way in asks this open window to show a scope (TASKW-REQ-12): `n` changes
   * on every request. Never persisted; the window applies it once and clears
   * it (TASKW-REQ-14).
   */
  nav?: { scopeId: string | null; view?: TasksView; n: number }
}

/**
 * The props a saved Tasks window carried before TASKW: `view` tree / day /
 * board and `focusId`, the tree's focused node. The focused node becomes the
 * scope; By day is Today; a Board without a focus has no equivalent (there is
 * no Board of the workspace) and opens on the workspace's opening view.
 * @spec TASKW-REQ-12
 */
function viewOf(data: Record<string, any>): TasksView | undefined {
  if (data.view === "day") return "today"
  if (data.view === "board") return data.scopeId || data.focusId ? "board" : undefined
  return data.view
}

export const todoWindowDefinition: WindowTypeDefinition<TodoWindowProps> = {
  type: "todo",
  audience: "user",
  displayName: "Tasks",
  icon: ListTodo,
  phIcon: "list-checks",
  color: "#F97316", // Orange
  component: TodoWindowContent,

  defaultSize: { width: 960, height: 680 },
  minSize: { width: 480, height: 360 },

  isLauncher: true,

  /**
   * The scope's name, "Tasks" on the workspace. A scope no window has read yet
   * (a reload, before the tree loads) shows "Tasks" until it has; the open
   * window publishes the live name to its tab (renames follow).
   * @spec TASKW-REQ-14
   */
  getTitle: (props) => (props.scopeId && scopeName(props.scopeId)) || i18n.t("windows.todo"),

  serialize: (props) => ({ workspaceId: props.workspaceId, appId: props.appId, scopeId: props.scopeId, view: props.view }),
  deserialize: (data) => ({
    workspaceId: data.workspaceId,
    appId: data.appId,
    scopeId: data.scopeId ?? data.focusId,
    view: viewOf(data),
  }),

  /** @spec NAV-REQ-20 */
  widget: TodoWidget,
  /** @spec NAV-REQ-21 — a scoped window belongs to this workspace; the workspace's views travel. */
  portable: (props) => (props.scopeId ? null : { view: props.view }),
}
