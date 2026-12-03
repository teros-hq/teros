/**
 * The one document that holds this install's update state: what the last manifest read offered, the
 * last failed read, the Setup switches, the last update started, and which notices each admin
 * closed.
 *
 * @spec UPD-REQ-5 UPD-REQ-7 UPD-REQ-12 UPD-REQ-14 UPD-REQ-31 UPD-REQ-37 UPD-REQ-38
 */

import type { Db } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import type { Offer } from "./versions"

/** A notice an admin closed: the version it was for, and when. */
export interface Dismissal {
  version: string
  at: Date
}

/** The update this backend last started, so the next start can tell how it ended. */
export interface StartedUpdate {
  version: string
  from: string | null
  automatic: boolean
  at: Date
}

export interface InstallUpdatesDocument {
  _id: "install"
  /** What the last successful manifest read offered, and when. */
  lastRead?: { at: Date; file: Offer }
  /** The last read that failed, and why. */
  lastFailure?: { at: Date; error: string }
  /** The automatic updates switch saved in Setup; absent until an admin touches it. */
  autoUpdate?: boolean
  /** The version an admin scheduled for tonight; null or absent = none (UPD-REQ-38). */
  scheduledVersion?: string | null
  /** A version whose automatic update failed: never tried again automatically. */
  failedAutoVersion?: string
  lastStarted?: StartedUpdate
  /** Closed notices, by userId. */
  dismissals?: Record<string, Dismissal>
  /** When each admin last saw the result of the last update, by userId. */
  resultSeen?: Record<string, Date>
}

const ID = "install" as const

/** A userId becomes a field name: refuse what Mongo would read as a path or an operator. */
function userKey(userId: string): string {
  if (!userId || /[.$]/.test(userId)) throw new Error("invalid userId")
  return userId
}

/** What the update service needs from storage; {@link UpdateStore} is the Mongo one. */
export interface UpdateStorePort {
  get(): Promise<InstallUpdatesDocument>
  recordRead(at: Date, file: Offer): Promise<void>
  recordFailure(at: Date, error: string): Promise<void>
  setAuto(enabled: boolean): Promise<void>
  setScheduledVersion(version: string | null): Promise<void>
  recordStarted(started: StartedUpdate): Promise<void>
  setFailedAutoVersion(version: string): Promise<void>
  dismiss(userId: string, dismissal: Dismissal): Promise<void>
  markResultSeen(userId: string, at: Date): Promise<void>
}

export class UpdateStore implements UpdateStorePort {
  constructor(private readonly db: Db) {}

  private coll() {
    return collection<InstallUpdatesDocument>(this.db, COLLECTIONS.installUpdates)
  }

  async get(): Promise<InstallUpdatesDocument> {
    return (await this.coll().findOne({ _id: ID })) ?? { _id: ID }
  }

  private async set(fields: Record<string, unknown>): Promise<void> {
    await this.coll().updateOne({ _id: ID }, { $set: fields }, { upsert: true })
  }

  async recordRead(at: Date, file: Offer): Promise<void> {
    await this.set({ lastRead: { at, file } })
  }

  async recordFailure(at: Date, error: string): Promise<void> {
    await this.set({ lastFailure: { at, error: error.slice(0, 300) } })
  }

  async setAuto(enabled: boolean): Promise<void> {
    await this.set({ autoUpdate: enabled })
  }

  async setScheduledVersion(version: string | null): Promise<void> {
    await this.set({ scheduledVersion: version })
  }

  async recordStarted(started: StartedUpdate): Promise<void> {
    await this.set({ lastStarted: started })
  }

  async setFailedAutoVersion(version: string): Promise<void> {
    await this.set({ failedAutoVersion: version })
  }

  async dismiss(userId: string, dismissal: Dismissal): Promise<void> {
    await this.set({ [`dismissals.${userKey(userId)}`]: dismissal })
  }

  async markResultSeen(userId: string, at: Date): Promise<void> {
    await this.set({ [`resultSeen.${userKey(userId)}`]: at })
  }
}
