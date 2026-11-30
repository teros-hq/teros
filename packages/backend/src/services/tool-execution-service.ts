import { generateToolExecutionId } from "@teros/core"
import type { AgentUsageDurationSource, ToolExecutionStatus } from "../types/database.js"

export interface ToolExecutionHandle {
  toolExecutionId: string
  monoStart: number
  wallStart: Date
}

export interface StartToolInput {
  sessionUsageId: string
  channelId: string
  userId: string
  agentId: string
  workspaceId: string
  stepIndex: number
  toolCallIndex: number
  toolName: string
  mcaId?: string
  input?: unknown
}

export interface EndToolInput {
  sessionUsageId: string
  handle: ToolExecutionHandle
  status: Exclude<ToolExecutionStatus, "running">
  errorMessage?: unknown
  durationSource?: AgentUsageDurationSource
  output?: unknown
}

export class ToolExecutionService {
  constructor(..._args: unknown[]) {}

  start(_input: StartToolInput): ToolExecutionHandle {
    return { toolExecutionId: generateToolExecutionId(), monoStart: performance.now(), wallStart: new Date() }
  }

  end(_input: EndToolInput): void {}
}
