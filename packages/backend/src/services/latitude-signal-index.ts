import type { Db } from "mongodb"

export interface LatitudeSignalBadge {
  slug: string
  name: string
  priority: string | null
  source: string
  deepLinkUrl: string
  trigger: string
}

export class LatitudeSignalIndex {
  constructor(_db: Db) {}

  async ensureIndexes(): Promise<void> {}

  async claimDelivery(_deliveryId: string, _now: Date): Promise<boolean> {
    return false
  }

  async record(_badge: LatitudeSignalBadge, _signalId: string, _traceIds: string[], _now: Date): Promise<void> {}

  async lookupByTraceIds(_traceIds: string[]): Promise<LatitudeSignalBadge | null> {
    return null
  }
}
