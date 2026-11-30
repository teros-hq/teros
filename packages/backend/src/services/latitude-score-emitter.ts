import type { Db } from "mongodb"
import type { Logger } from "pino"

export type ScoreReason = "thumbs_down" | "tool_error"

export interface ScoreSubmitPayload {
  value: number
  passed: boolean
  feedback: string
  sourceId: string
  trace: { by: "id"; id: string }
  metadata: Record<string, string | number | boolean>
}

export type ScoreSubmitResult =
  | { kind: "ok" }
  | { kind: "trace_not_found" }
  | { kind: "rate_limited"; retryAfterMs?: number }
  | { kind: "error"; status?: number }

export interface ScoreClient {
  submit(payload: ScoreSubmitPayload): Promise<ScoreSubmitResult>
}

export interface LatitudeScoreClientConfig {
  apiBaseUrl: string
  token: string
  project: string
  timeoutMs?: number
}

export function createLatitudeScoreClient(_config: LatitudeScoreClientConfig): ScoreClient {
  return {
    async submit(): Promise<ScoreSubmitResult> {
      return { kind: "error" }
    },
  }
}

export interface LatitudeScoreMetrics {
  recordEmitted(reason: ScoreReason): void
  recordDelivered(): void
  recordDropped(cause: "cap" | "error" | "trace_not_found" | "rate_limited"): void
  recordTraceNotFoundRetry(): void
  setInFlight(n: number): void
}

export interface LatitudeScoreEmitterDeps {
  db: Db
  client: ScoreClient
  isEnabled: () => boolean
  log: Logger
  sourceId?: string
  maxConcurrency?: number
  initialDelayMs?: number
  retryDelayMs?: number
  maxRetries?: number
  sleep?: (ms: number) => Promise<void>
  metrics?: LatitudeScoreMetrics
}

export class LatitudeScoreEmitter {
  constructor(_deps: LatitudeScoreEmitterDeps) {}

  emitMessageFeedback(_input: { messageId: string; rating: "up" | "down" }): void {}

  emitSessionFailure(_input: { sessionUsageId: string }): void {}

  async shutdown(): Promise<void> {}
}
