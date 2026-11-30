import type { LLMUsage } from "../types/database"

export interface TrackUsageParams {
  userId: string
  workspaceId?: string
  organizationId?: string
  agentId: string
  coreId: string
  channelId: string
  messageId: string
  step?: number
  sessionUsageId?: string
  provider: LLMUsage["provider"]
  modelId: string
  modelString: string
  actualModel?: string
  actualProvider?: string
  providerMetadata?: Record<string, any>
  promptTokens: number
  completionTokens: number
  totalTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  generationId?: string
  parameters?: Record<string, any>
  stopReason?: "end_turn" | "tool_calls" | "max_tokens" | "error"
  toolCallsCount?: number
  latencyMs?: number
  ttftMs?: number
  fallbackUsed?: boolean
  primaryErrorClass?: string
  tags?: string[]
  notes?: string
}

export class UsageTrackingService {
  constructor(..._args: unknown[]) {}

  async trackUsage(_params: TrackUsageParams): Promise<void> {}
}
