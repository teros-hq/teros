import type { Db } from "mongodb"
import type { Logger } from "pino"
import type { SpanTreeExporter } from "./otel-latitude-exporter.js"
import type { SpanAttrValue } from "./otel-span-builder.js"

export interface SessionTraceExportMetrics {
  recordEnqueued(spanCount: number): void
  recordExportResult(ok: boolean, spanCount: number): void
  recordBuildError(): void
  recordDropped(): void
  setInFlight(n: number): void
}

export interface SessionTraceExporterDeps {
  db: Db
  transport: SpanTreeExporter
  isEnabled: () => boolean
  log: Logger
  rootAttrs?: Record<string, SpanAttrValue>
  maxConcurrency?: number
  metrics?: SessionTraceExportMetrics
}

export class SessionTraceExporter {
  constructor(_deps: SessionTraceExporterDeps) {}

  exportTurn(_sessionUsageId: string): void {}

  async shutdown(): Promise<void> {}
}
