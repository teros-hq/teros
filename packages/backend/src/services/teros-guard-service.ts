import type { TerosLane } from "../models/providers/teros"

import type { GuardVerdict } from "../types/permissions"

export interface GuardEvaluationInput {
  toolName: string
  appId: string
  input: Record<string, any>
  userRequest: string
  recentContext: string
  lane: TerosLane
}

export interface GuardEvaluation {
  verdict: GuardVerdict
  reason: string
  latencyMs: number
  failOpen: boolean
  cached: boolean
  failReason?: string
}

export class TerosGuardService {
  constructor(..._args: unknown[]) {}

  clearTurnCache(): void {}

  async isZdrCompatible(_lane: TerosLane): Promise<boolean> {
    return false
  }

  async evaluate(_call: GuardEvaluationInput): Promise<GuardEvaluation> {
    return { verdict: "pass", reason: "", latencyMs: 0, failOpen: true, cached: false, failReason: "not-available" }
  }
}
