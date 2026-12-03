import type { Transport } from "./transport/types"

/**
 * Community updates as the notice and Setup > Updates show them, for one system admin.
 * Mirrors `UpdatesStatus` of packages/backend/src/services/updates/update-service.ts.
 * @spec UPD-REQ-11 UPD-REQ-31 UPD-REQ-37 UPD-REQ-38
 */
export interface UpdatesStatus {
  checkEnabled: boolean
  runningVersion: string | null
  available: { version: string; security: boolean; notesUrl: string; publishedAt: string } | null
  lastCheckAt: string | null
  lastFailure: { at: string; error: string } | null
  auto: {
    enabled: boolean
    source: "TEROS_AUTOUPDATE" | "setup" | "default"
    locked: boolean
  }
  /** Why the available version installs tonight between 03:00 and 05:00, or null. */
  installsTonight: "automatic" | "scheduled" | null
  /** "Schedule for later" is offered. */
  canSchedule: boolean
  canUpdate: boolean
  inProgress: { step: string; version: string } | null
  lastUpdate: {
    step: string
    version: string
    from: string
    at: string
    message: string
    log: string
  } | null
  showNotice: boolean
  showResult: boolean
  blockedByLocalWork: string | null
  failedAutoVersion: string | null
}

/** The `updates.*` actions. Every one answers FORBIDDEN to non-admins. @spec UPD-REQ-10 */
export class UpdatesApi {
  constructor(private readonly transport: Transport) {}

  status(): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>("updates.status", undefined, { timeout: 30_000 })
  }

  checkNow(): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>("updates.check-now", undefined, {
      timeout: 30_000,
    })
  }

  /** No argument: the backend installs the latest of its last read (UPD-REQ-17). */
  updateNow(): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>("updates.update-now", undefined, {
      timeout: 330_000,
    })
  }

  /** No argument: the backend schedules the latest of its last read for tonight (UPD-REQ-38). */
  scheduleTonight(): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>("updates.schedule", undefined, {
      timeout: 30_000,
    })
  }

  /** Removes tonight's schedule (UPD-REQ-38). */
  cancelSchedule(): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>("updates.cancel-schedule", undefined, {
      timeout: 30_000,
    })
  }

  /** The automatic updates switch (UPD-REQ-14). */
  setAuto(enabled: boolean): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>(
      "updates.set-auto",
      { enabled },
      { timeout: 30_000 },
    )
  }

  dismiss(version: string): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>(
      "updates.dismiss",
      { version },
      { timeout: 30_000 },
    )
  }

  ackResult(): Promise<UpdatesStatus> {
    return this.transport.request<UpdatesStatus>("updates.ack-result", undefined, {
      timeout: 30_000,
    })
  }
}
