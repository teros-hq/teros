/**
 * Focus or Advanced, saved in the person's account. Both ways in use it: the
 * switch at the bottom of the Focus sidebar and the entry in Advanced's menu.
 *
 * @spec FOCUS-REQ-3 @spec FOCUS-REQ-4
 */
import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useAuthStore } from "../../store/authStore"
import type { InterfaceMode } from "../../store/focusShell"
import { hasActiveRecording } from "../../store/recordingSessionStore"
import { useTilingStore } from "../../store/tilingStore"
import { hasUnsavedWork } from "../../store/unsavedWork"
import { useToast } from "../Toast"

export function useInterfaceMode(): (next: InterfaceMode) => Promise<void> {
  const { t } = useTranslation()
  const toast = useToast()

  return useCallback(
    async (next) => {
      const { user, updateProfile } = useAuthStore.getState()
      const before = user?.interfaceMode ?? "advanced"
      if (before === next) return
      if (hasActiveRecording()) return toast.error(t("focus.mode.recording"))
      const unsaved = Object.keys(useTilingStore.getState().windows).find(hasUnsavedWork)
      if (unsaved) {
        useTilingStore.getState().focusWindow(unsaved)
        return toast.error(t("focus.mode.unsaved"))
      }
      updateProfile({ interfaceMode: next })
      try {
        await getTerosClient().profile.updateProfile({ interfaceMode: next })
      } catch (err) {
        console.error("Failed to save the interface mode:", err)
        updateProfile({ interfaceMode: before })
        toast.error(t("focus.mode.saveFailed"))
      }
    },
    [t, toast],
  )
}
