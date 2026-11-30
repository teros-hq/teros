import type { SessionTraceExportMetrics } from "./session-trace-export-service.js"

export interface LatitudeExportMetricsSnapshot {
  spans_enqueued: number
  spans_exported: number
  spans_failed: number
  turns_dropped: number
  build_errors: number
  export_batches_ok: number
  export_batches_failed: number
  in_flight: number
  latitude_reachable: number
  last_export_ok_at_ms: number
}

export class LatitudeExportMetrics implements SessionTraceExportMetrics {
  constructor(_now: () => number = () => Date.now()) {}

  recordEnqueued(_spanCount: number): void {}

  recordExportResult(_ok: boolean, _spanCount: number): void {}

  recordBuildError(): void {}

  recordDropped(): void {}

  setInFlight(_n: number): void {}

  snapshot(): LatitudeExportMetricsSnapshot {
    return {
      spans_enqueued: 0,
      spans_exported: 0,
      spans_failed: 0,
      turns_dropped: 0,
      build_errors: 0,
      export_batches_ok: 0,
      export_batches_failed: 0,
      in_flight: 0,
      latitude_reachable: 1,
      last_export_ok_at_ms: 0,
    }
  }
}
