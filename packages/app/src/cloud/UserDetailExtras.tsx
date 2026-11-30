import type React from "react"
import type { UserDetailEnrichment, UserSummary } from "../services/AdminApi"
import type { CloudUserFields } from "./AdminTypes"

export type CloudUserTabKey = never

export const CLOUD_USER_TABS: Array<{ key: CloudUserTabKey; labelKey: string; icon: string }> = []

export function mergeCloudUserFields(_user: UserSummary, _detail: UserDetailEnrichment): CloudUserFields {
  return {}
}

export function renderCloudUserTab(
  _tab: string,
  _props: {
    user: UserSummary
    detail: UserDetailEnrichment | null
    onUpdate: (patch: Partial<UserSummary>) => void
    onChanged: () => void
  },
): React.ReactNode {
  return null
}

export interface CloudUserDetailStat {
  key: string
  labelKey: string
  format: (stats: UserDetailEnrichment["stats"] | undefined) => string
}

export const CLOUD_USER_DETAIL_STATS: CloudUserDetailStat[] = []
