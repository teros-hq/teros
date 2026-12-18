/**
 * Which windows hold changes nobody has saved yet. Focus reads it before it
 * replaces a window or changes the mode (FOCUS-REQ-4, FOCUS-REQ-6).
 */
import { useEffect } from "react"
import { create } from "zustand"

export const useUnsavedWork = create<{ windows: Record<string, true> }>()(() => ({ windows: {} }))

export const hasUnsavedWork = (windowId: string): boolean => windowId in useUnsavedWork.getState().windows

/** The window says whether it has unsaved changes; unmounting clears it. @spec FOCUS-REQ-4 */
export function useReportUnsavedWork(windowId: string, unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return
    useUnsavedWork.setState((s) => ({ windows: { ...s.windows, [windowId]: true } }))
    return () =>
      useUnsavedWork.setState((s) => {
        const { [windowId]: _gone, ...windows } = s.windows
        return { windows }
      })
  }, [windowId, unsaved])
}
