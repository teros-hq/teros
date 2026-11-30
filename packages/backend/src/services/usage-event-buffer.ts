import type { AgentUsageEvent } from "../types/database.js"

export interface UsageEventBufferMetrics {
  events_enqueued: number
  events_flushed: number
  events_dropped: number
  events_retried: number
  flush_errors: number
  flush_latency_ms_p50: number
  flush_latency_ms_p95: number
  queue_depth: number
  queue_depth_high_water: number
  dead_letter_total_size_bytes: number
}

export class UsageEventBuffer {
  constructor(..._args: unknown[]) {}

  start(): void {}

  emit(_event: AgentUsageEvent): void {}

  async flush(): Promise<void> {}

  async shutdown(_opts?: { timeoutMs?: number }): Promise<void> {}

  async getMetrics(): Promise<UsageEventBufferMetrics> {
    return {
      events_enqueued: 0,
      events_flushed: 0,
      events_dropped: 0,
      events_retried: 0,
      flush_errors: 0,
      flush_latency_ms_p50: 0,
      flush_latency_ms_p95: 0,
      queue_depth: 0,
      queue_depth_high_water: 0,
      dead_letter_total_size_bytes: 0,
    }
  }
}
