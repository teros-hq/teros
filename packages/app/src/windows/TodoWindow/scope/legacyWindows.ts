/**
 * The Board, Project and Projects windows are views of the Tasks window now
 * (TASKW-REQ-12): a saved layout (or a pin) that still holds one of them opens
 * a Tasks window on the equivalent scope and view. Pure.
 *
 *   board    with a project → that project's Summary
 *   board    without one    → the workspace's Projects (it was the project picker)
 *   project                 → that project's Summary
 *   projects                → the workspace's Projects
 */
import type { TodoWindowProps } from "../definition"

/** Its place is "Waiting for you" now. @spec WAIT-REQ-9 */
export const LEGACY_APPROVALS_WINDOW = "pending-approvals"

/** The window types that are not offered any more. @spec TASKW-REQ-12 */
export const LEGACY_TASK_WINDOWS = ["board", "project", "projects"] as const

/**
 * The Tasks window a saved `board`, `project` or `projects` window opens as;
 * null for any other type.
 * @spec TASKW-REQ-12
 */
export function legacyTasksWindow(type: string, props: Record<string, any>): { type: "todo"; props: TodoWindowProps } | null {
  const workspaceId: string | undefined = props.workspaceId
  if ((type === "board" || type === "project") && props.projectId)
    return { type: "todo", props: { workspaceId, scopeId: props.projectId, view: "summary" } }
  if (type === "board" || type === "projects") return { type: "todo", props: { workspaceId, view: "projects" } }
  return null
}

type Saved = { type: string; props: Record<string, any> }

/** What a saved window of a type that is not offered any more opens as. */
const replacement = (type: string, props: Record<string, any>): Saved | null =>
  type === LEGACY_APPROVALS_WINDOW ? { type: "waiting", props: {} } : legacyTasksWindow(type, props)

/**
 * A saved window, with a legacy type replaced by the window that has its
 * content now (its history entries too); any other window as it was.
 * @spec TASKW-REQ-12, WAIT-REQ-9
 */
export function migrateLegacyWindow<W extends { type: string; props: Record<string, any>; history?: Array<{ type: string; props: Record<string, any> }> }>(w: W): W {
  const to = replacement(w.type, w.props ?? {})
  const history = w.history?.map((e) => replacement(e.type, e.props ?? {}) ?? e)
  if (!to && !history) return w
  return { ...w, ...(to ? { type: to.type, props: to.props } : {}), ...(history ? { history } : {}) }
}
