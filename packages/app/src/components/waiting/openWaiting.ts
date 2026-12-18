import { useTilingStore } from "../../store/tilingStore"
import { getActiveWorkspaceId } from "../../store/workspaceStoreRef"

/** Each request a new number: the open window acts on every one. */
let asked = 0

/**
 * "Waiting for you", on one of its items when it is given. The window already
 * open is used again. @spec WAIT-REQ-9
 */
export function openWaiting(itemId?: string): void {
  const tiling = useTilingStore.getState()
  const pick = itemId ? { pick: { id: itemId, n: ++asked } } : {}
  const open = Object.values(tiling.windows).find(
    (w) => w.type === "waiting" && w.desktopIndex === tiling.activeDesktopIndex,
  )
  if (open) {
    if (itemId) tiling.updateWindowProps(open.id, pick)
    tiling.focusWindow(open.id)
    return
  }
  tiling.openWindow("waiting", { workspaceId: getActiveWorkspaceId() ?? undefined, ...pick }, false)
}
