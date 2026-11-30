/**
 * Ways in to the Tasks window (TASKW-REQ-12): the navbar, the launcher, Home
 * and chat links open the Tasks window on a scope. When a Tasks window of
 * that workspace is already open on the active desktop it is reused — it is
 * focused and asked to show the scope — instead of opening a second one.
 */
import { useTilingStore } from "../../../store/tilingStore"
import { getActiveWorkspaceId } from "../../../store/workspaceStoreRef"
import type { TasksView } from "./scopeModel"

/** Each request a new number: the open window acts on every one (never persisted). */
let navSeq = 0

/**
 * Show `scopeId` (null = the workspace) in the workspace's Tasks window,
 * reusing the open one; `inNewTab` (ctrl/cmd-click) always opens another.
 * @spec TASKW-REQ-12
 */
export function openTasks(
  workspaceId: string | null | undefined,
  target: { scopeId: string | null; view?: TasksView },
  opts: { inNewTab?: boolean } = {},
): void {
  const tiling = useTilingStore.getState()
  const active = getActiveWorkspaceId()
  // A Tasks window without a workspace of its own shows the active one.
  const ws = workspaceId ?? active
  const open = opts.inNewTab
    ? undefined
    : Object.values(tiling.windows).find(
        (w) => w.type === "todo" && w.desktopIndex === tiling.activeDesktopIndex && (w.props.workspaceId ?? active) === ws,
      )
  if (open) {
    tiling.updateWindowProps(open.id, { nav: { scopeId: target.scopeId, view: target.view, n: ++navSeq } })
    tiling.focusWindow(open.id)
    return
  }
  tiling.openWindow(
    "todo",
    { workspaceId: ws ?? undefined, ...(target.scopeId ? { scopeId: target.scopeId } : {}), ...(target.view ? { view: target.view } : {}) },
    !!opts.inNewTab,
  )
}
