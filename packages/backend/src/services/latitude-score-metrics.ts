import type { LatitudeScoreMetrics, ScoreReason } from "./latitude-score-emitter.js"

export interface LatitudeScoreMetricsSnapshot {
  scores_emitted_thumbs_down: number
  scores_emitted_tool_error: number
  scores_delivered: number
  scores_dropped_cap: number
  scores_dropped_error: number
  scores_dropped_trace_not_found: number
  scores_dropped_rate_limited: number
  trace_not_found_retries: number
  in_flight: number
  latitude_scores_reachable: number
  last_delivered_at_ms: number
}

export class LatitudeScoreMetricsRecorder implements LatitudeScoreMetrics {
  constructor(_now: () => number = () => Date.now()) {}

  recordEmitted(_reason: ScoreReason): void {}

  recordDelivered(): void {}

  recordDropped(_cause: "cap" | "error" | "trace_not_found" | "rate_limited"): void {}

  recordTraceNotFoundRetry(): void {}

  setInFlight(_n: number): void {}

  snapshot(): LatitudeScoreMetricsSnapshot {
    return {
      scores_emitted_thumbs_down: 0,
      scores_emitted_tool_error: 0,
      scores_delivered: 0,
      scores_dropped_cap: 0,
      scores_dropped_error: 0,
      scores_dropped_trace_not_found: 0,
      scores_dropped_rate_limited: 0,
      trace_not_found_retries: 0,
      in_flight: 0,
      latitude_scores_reachable: 1,
      last_delivered_at_ms: 0,
    }
  }
}
