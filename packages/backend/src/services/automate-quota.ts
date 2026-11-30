import type { Db } from 'mongodb'
import type { AutomateModel } from '../models/automate'
import type { AutomateStarter } from '../types/database-automate'
import type { AutomateGateResult, AutomateRunner } from './automate-runner'
import type { PubSubService } from './pubsub-service'

export interface AutomateQuotaStatus {
  limit: number
  used: number
  remaining: number | null
  exhausted: boolean
  resetsAt: string
}

export interface AutomateQuotaTopStarter {
  starterId: string
  name: string
  workspaceId: string
  count: number
}

export function nextUtcMidnight(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString()
}

export class AutomateQuotaService {
  constructor(_db: Db, _model: AutomateModel) {}

  async getStatus(_createdBy: string, now: Date = new Date()): Promise<AutomateQuotaStatus> {
    return { limit: 0, used: 0, remaining: null, exhausted: false, resetsAt: nextUtcMidnight(now) }
  }

  async topStartersToday(_createdBy: string): Promise<AutomateQuotaTopStarter[]> {
    return []
  }

  async check(_starter: AutomateStarter): Promise<AutomateGateResult> {
    return { allowed: true }
  }
}

export interface AutomateQuotaWiring {
  db: Db
  automateModel: AutomateModel
  automateRunner: AutomateRunner
  pubSubService: PubSubService
  [key: string]: unknown
}

export function wireAutomateQuota({ automateRunner, pubSubService }: AutomateQuotaWiring): void {
  automateRunner.setOnExecutionRecorded(async (starter, result, ctx) => {
    if (!starter.createdBy) return
    pubSubService.broadcastToUser(starter.createdBy, {
      type: 'automate.run-recorded',
      execution: {
        starterId: starter.starterId,
        workspaceId: starter.workspaceId,
        source: ctx.source,
        ok: result.ok,
        refused: result.refused === true,
        error: result.error,
        at: new Date().toISOString(),
      },
    })
  })
}

export function automateQuotaHttpRefusal(
  _result: { refused?: boolean; error?: string },
  _starterId: string,
): { status: number; body: Record<string, unknown> } | null {
  return null
}
