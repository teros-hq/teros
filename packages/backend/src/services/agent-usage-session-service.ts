import { generateSessionUsageId } from "@teros/core"
import type {
  AgentUsageDurationSource,
  AgentUsageErrorKind,
  AgentUsageSessionStatus,
  AgentUsageTriggerKind,
  LLMUsage,
  SessionDeltaPayload,
} from "../types/database.js"

export interface SessionUsageHandle {
  sessionUsageId: string
  monoStart: number
  wallStart: Date
  execMonoStart?: number
  parentSessionUsageId: string | null
  rootSessionUsageId: string
}

export interface StartSessionInput {
  parentSessionUsageId: string | null
  rootSessionUsageId?: string
  triggerKind: AgentUsageTriggerKind
  userId: string
  agentId: string
  workspaceId: string
  channelId: string
  coreId?: string
  provider: LLMUsage["provider"]
  modelId: string
  actualProvider?: string
  actualModel?: string
  lane?: "interactive" | "background"
}

export interface EndSessionInput {
  handle: SessionUsageHandle
  status: AgentUsageSessionStatus
  durationSource?: AgentUsageDurationSource
  durationCapped?: boolean
  errorKind?: AgentUsageErrorKind
  errorMessage?: unknown
  errorSubReason?: string
  upstreamMessage?: unknown
}

export class AgentUsageSessionService {
  constructor(..._args: unknown[]) {}

  start(input: StartSessionInput): SessionUsageHandle {
    const sessionUsageId = generateSessionUsageId()
    return {
      sessionUsageId,
      monoStart: performance.now(),
      wallStart: new Date(),
      parentSessionUsageId: input.parentSessionUsageId,
      rootSessionUsageId: input.rootSessionUsageId ?? sessionUsageId,
    }
  }

  markRunning(_handle: SessionUsageHandle): void {}

  recordDelta(_sessionUsageId: string, _payload: SessionDeltaPayload): void {}

  end(_input: EndSessionInput): void {}
}

export function classifyError(_err: unknown): AgentUsageErrorKind {
  return "unknown"
}
