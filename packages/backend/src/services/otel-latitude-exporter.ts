import type { SpanDTO } from "./otel-span-builder.js"

export interface LatitudeExporterHooks {
  onEnqueue?: (count: number) => void
  onExportResult?: (ok: boolean, count: number) => void
}

export interface LatitudeExporterConfig {
  url: string
  token: string
  project: string
  serviceName?: string
  maxExportBatchSize?: number
  maxQueueSize?: number
  scheduledDelayMillis?: number
  exportTimeoutMillis?: number
  attributeValueLengthLimit?: number
  hooks?: LatitudeExporterHooks
}

export interface SpanTreeExporter {
  export(spans: SpanDTO[]): void
  forceFlush(): Promise<void>
  shutdown(): Promise<void>
}

export function createLatitudeExporter(_config: LatitudeExporterConfig): SpanTreeExporter {
  return {
    export() {},
    async forceFlush() {},
    async shutdown() {},
  }
}
