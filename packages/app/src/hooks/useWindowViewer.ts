import { useMemo } from "react"
import { resolvePublicEdition } from "../config/edition"
import { canSeeWindow, type WindowViewer, windowRegistry } from "../services/windowRegistry"
import { useAuthStore } from "../store/authStore"
import { getResolvedFlag, useFeatureFlagsStore } from "../store/featureFlagsStore"

export function currentWindowViewer(): WindowViewer {
  const user = useAuthStore.getState().user
  return {
    role: user?.role,
    devtools: !!getResolvedFlag<boolean>(useFeatureFlagsStore.getState(), "devtools.enabled"),
    edition: resolvePublicEdition(user?.edition),
  }
}

export function useWindowViewer(): WindowViewer {
  const role = useAuthStore((s) => s.user?.role)
  const edition = resolvePublicEdition(useAuthStore((s) => s.user?.edition))
  const flags = useFeatureFlagsStore((s) => s.flags)
  const devtools = !!getResolvedFlag<boolean>({ flags }, "devtools.enabled")
  return useMemo(() => ({ role, devtools, edition }), [role, devtools, edition])
}

export function viewerCanOpenType(type: string, viewer: WindowViewer): boolean {
  const def = windowRegistry.get(type)
  return !!def && canSeeWindow(def, viewer)
}
