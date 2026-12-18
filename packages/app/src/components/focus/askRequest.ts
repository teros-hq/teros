/** "Ask for something" in the navbar: each request puts the cursor in Home's box. @spec FOCUS-REQ-9 */
import { create } from "zustand"
import { useTilingStore } from "../../store/tilingStore"
import { useWorkspaceStore } from "../../store/workspaceStore"

export const useAskRequest = create<{ n: number }>()(() => ({ n: 0 }))

/** Open a place of the active workspace. */
export function openPlace(type: string): void {
  useTilingStore.getState().openWindow(type, { workspaceId: useWorkspaceStore.getState().activeWorkspaceId ?? undefined })
}

export function askForSomething(): void {
  openPlace("home")
  useAskRequest.setState((s) => ({ n: s.n + 1 }))
}
