import { useTranslation } from "react-i18next"
import { useCloudAdminAttention } from "../../cloud/NavExtras"
import { useWindowViewer } from "../../hooks/useWindowViewer"
import { pendingSetupCount, useEnsureSetupStatus, useSetupStore } from "../../store/setupStore"
import { visibleAdminNavTypes } from "./adminNavTypes"

export interface AdminAttention {
  count: number
  label: string | null
}

export function useAdminAttention(isAdmin: boolean): AdminAttention {
  const { t } = useTranslation()
  useEnsureSetupStatus()
  const visible = visibleAdminNavTypes(useWindowViewer())
  const setup = useSetupStore((s) => pendingSetupCount(s.status))
  // The cloud's own entries count through the cloud piece; the Community tree has none.
  const cloud = useCloudAdminAttention(visible)
  if (!isAdmin) return { count: 0, label: null }
  const setupCount = visible.includes("setup") ? setup : 0
  const count = setupCount + cloud.count
  if (count === 0) return { count: 0, label: null }
  const parts = [
    t("nav.attention.label", { count }),
    setupCount > 0 ? t("nav.attention.setup", { count: setupCount }) : null,
    cloud.label,
  ].filter((x): x is string => !!x)
  return { count, label: parts.join(" ") }
}
