export const CLOUD_ADMIN_NAV_TYPES = [] as const

export type CloudAdminNavType = (typeof CLOUD_ADMIN_NAV_TYPES)[number]

export interface CloudNavEntry {
  icon: string
  label: string
  testID: string
  count?: number | string
}

export function useCloudAdminNavEntries(): Record<CloudAdminNavType, CloudNavEntry> {
  return {}
}
