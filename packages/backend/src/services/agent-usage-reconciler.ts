export interface ReconcilerOptions {
  staleThresholdMin: number
  intervalMs: number
  leaderLockTtlMs: number
}

export const DEFAULT_RECONCILER_OPTS: ReconcilerOptions = {
  staleThresholdMin: 0,
  intervalMs: 0,
  leaderLockTtlMs: 0,
}

export interface ReconcilerMetrics {
  reconcile_sessions_closed: number
  reconcile_tools_closed: number
  reconcile_errors: number
  reconcile_last_run_at: number | null
  reconcile_skipped_not_leader: number
  reconcile_batch_saturated: number
}

export class AgentUsageReconciler {
  constructor(..._args: unknown[]) {}

  start(): void {}

  stop(): void {}

  getMetrics(): ReconcilerMetrics {
    return {
      reconcile_sessions_closed: 0,
      reconcile_tools_closed: 0,
      reconcile_errors: 0,
      reconcile_last_run_at: null,
      reconcile_skipped_not_leader: 0,
      reconcile_batch_saturated: 0,
    }
  }

  async runOnce(): Promise<{ sessionsClosed: number; toolsClosed: number }> {
    return { sessionsClosed: 0, toolsClosed: 0 }
  }
}
