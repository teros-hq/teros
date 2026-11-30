import { createHash } from "crypto"

export type SpanAttrValue = string | number | boolean | string[]

export interface SpanDTO {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: "INTERNAL"
  startEpochMs: number
  endEpochMs: number
  attributes: Record<string, SpanAttrValue>
  status?: { code: "ERROR"; message?: string }
}

export function traceIdFor(rootSessionUsageId: string): string {
  return createHash("sha256").update(`trace|${rootSessionUsageId}`).digest("hex").slice(0, 32)
}
