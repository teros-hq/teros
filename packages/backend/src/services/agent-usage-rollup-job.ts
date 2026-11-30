import type { Db } from "mongodb"

export interface RollupJobOptions {
  offsetMin: number
  catchUpHours: number
  leaderLockTtlMs: number
}

export interface RollupMetrics {
  rollup_job_duration_ms: number
  rollup_docs_written: number
  rollup_errors: number
  rollup_lag_hours: number
  rollup_last_run_at: number | null
  rollup_skipped_not_leader: number
}

export class AgentUsageRollupJob {
  constructor(..._args: unknown[]) {}

  start(): void {}

  stop(): void {}

  getMetrics(): RollupMetrics {
    return {
      rollup_job_duration_ms: 0,
      rollup_docs_written: 0,
      rollup_errors: 0,
      rollup_lag_hours: 0,
      rollup_last_run_at: null,
      rollup_skipped_not_leader: 0,
    }
  }

  async runOnce(): Promise<{ hoursProcessed: number; docsWritten: number }> {
    return { hoursProcessed: 0, docsWritten: 0 }
  }

  async processHour(_hourBucket: Date): Promise<number> {
    return 0
  }

  async computeUserBilledMsForHour(_hourBucket: Date): Promise<Map<string, number>> {
    return new Map()
  }

  async computeUserActiveMsForHour(_hourBucket: Date): Promise<Map<string, number>> {
    return new Map()
  }
}

export function truncateToHourUTC(date: Date): Date {
  const d = new Date(date)
  d.setUTCMinutes(0, 0, 0)
  return d
}

export function enumerateHourBuckets(start: Date, end: Date): Date[] {
  const buckets: Date[] = []
  let cur = truncateToHourUTC(start)
  const stop = truncateToHourUTC(end)
  while (cur < stop) {
    buckets.push(cur)
    cur = new Date(cur.getTime() + 3_600_000)
  }
  return buckets
}

export async function computeBillableHorizon(_db: Db, now: Date): Promise<Date> {
  return truncateToHourUTC(now)
}
