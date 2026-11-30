import { viewerCanOpenType } from "../../hooks/useWindowViewer"
import type { WindowViewer } from "../../services/windowRegistry"
import { CLOUD_ADMIN_NAV_TYPES } from "../../cloud/NavExtras"

export const ADMIN_NAV_TYPES = [
  "setup",
  "agent-cores",
  "mcas",
  "users",
  "monitoring",
  "latitude-signals",
  "feature-flags",
  "teros-provider",
  ...CLOUD_ADMIN_NAV_TYPES,
] as const

export type AdminNavType = (typeof ADMIN_NAV_TYPES)[number]

export function visibleAdminNavTypes(viewer: WindowViewer): AdminNavType[] {
  return ADMIN_NAV_TYPES.filter((type) => viewerCanOpenType(type, viewer))
}
