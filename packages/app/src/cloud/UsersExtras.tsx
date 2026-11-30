import type { ReactNode } from "react"
import type { UserSummary } from "../services/AdminApi"

export interface UsersCloudChip {
  key: string
  label: string
  onRemove: () => void
}

export interface UsersCloudExtras {
  query: Record<string, unknown>
  queryKey: string
  observe: (users: UserSummary[]) => void
  active: boolean
  reset: () => void
  chips: UsersCloudChip[]
  kpiCount: number
  renderKpis: (summary: object) => ReactNode
  renderFilters: () => ReactNode
  columnsVisible: (listWidth: number) => boolean
  renderHeaderCells: (visible: boolean) => ReactNode
  renderRowCells: (user: UserSummary, visible: boolean) => ReactNode
}

const NONE: UsersCloudExtras = {
  query: {},
  queryKey: "",
  observe: () => {},
  active: false,
  reset: () => {},
  chips: [],
  kpiCount: 0,
  renderKpis: () => null,
  renderFilters: () => null,
  columnsVisible: () => false,
  renderHeaderCells: () => null,
  renderRowCells: () => null,
}

export function useUsersCloudExtras(_setPage: (page: number) => void): UsersCloudExtras {
  return NONE
}
