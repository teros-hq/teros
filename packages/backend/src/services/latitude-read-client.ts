export interface LatitudeSignalSummary {
  id: string
  slug: string
  name: string
  description: string
  source: string
  states: string[]
  muted: boolean
  occurrences: number
  affectedSessionsPercent: number
  trend: Array<{ bucket: string; count: number }>
  tags: string[]
  firstSeenAt: string | null
  lastSeenAt: string | null
  deepLinkUrl: string
}

export interface ListSignalsParams {
  limit?: number
  cursor?: string | null
  lifecycleGroup?: "active" | "archived"
  sortBy?: "lastSeen" | "occurrences" | "state"
  sortDirection?: "asc" | "desc"
  query?: string
}

export type ListSignalsOutcome =
  | { kind: "ok"; signals: LatitudeSignalSummary[]; nextCursor: string | null; hasMore: boolean }
  | { kind: "unauthorized" }
  | { kind: "error"; status?: number }

export interface LatitudeReadClient {
  listSignals(params: ListSignalsParams): Promise<ListSignalsOutcome>
}

export interface LatitudeReadClientConfig {
  apiBaseUrl: string
  webBaseUrl?: string
  token: string
  project: string
  timeoutMs?: number
}

export function createLatitudeReadClient(_config: LatitudeReadClientConfig): LatitudeReadClient {
  return {
    async listSignals(): Promise<ListSignalsOutcome> {
      return { kind: "error" }
    },
  }
}
