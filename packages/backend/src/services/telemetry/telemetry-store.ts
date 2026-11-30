/**
 * The one document that holds this install's telemetry identity and state.
 *
 * @spec TELEM-REQ-3 TELEM-REQ-4 TELEM-REQ-7
 */

import { randomUUID } from 'node:crypto';
import type { Db } from 'mongodb';
import { COLLECTIONS, collection } from '../../db';

export interface TelemetryResult {
  at: Date;
  ok: boolean;
  /** HTTP status of the receiver, absent when the request did not complete. */
  status?: number;
}

export interface InstallTelemetryDocument {
  _id: 'install';
  installId: string;
  createdAt: Date;
  /** The switch saved from Setup; absent until an admin touches it. */
  enabled?: boolean;
  lastAttemptAt?: Date;
  lastResult?: TelemetryResult;
  /** Recent backend starts, newest last. */
  starts?: Date[];
}

const ID = 'install' as const;
const MAX_STARTS = 50;

export class TelemetryStore {
  constructor(
    private readonly db: Db,
    private readonly newId: () => string = randomUUID,
  ) {}

  private coll() {
    return collection<InstallTelemetryDocument>(this.db, COLLECTIONS.installTelemetry);
  }

  /** Returns the document, creating it with a random install id on first use. */
  async ensure(now: Date): Promise<InstallTelemetryDocument> {
    await this.coll().updateOne(
      { _id: ID },
      { $setOnInsert: { installId: this.newId(), createdAt: now } },
      { upsert: true },
    );
    return (await this.coll().findOne({ _id: ID })) as InstallTelemetryDocument;
  }

  async get(): Promise<InstallTelemetryDocument | null> {
    return this.coll().findOne({ _id: ID });
  }

  async recordStart(now: Date): Promise<void> {
    await this.coll().updateOne({ _id: ID }, { $push: { starts: { $each: [now], $slice: -MAX_STARTS } } });
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.coll().updateOne({ _id: ID }, { $set: { enabled } });
  }

  /**
   * Claims the next report for this process. Succeeds for exactly one caller
   * among the processes that share the database, and only when the previous
   * attempt is older than `minGapMs`.
   */
  async claim(now: Date, minGapMs: number): Promise<boolean> {
    const before = new Date(now.getTime() - minGapMs);
    const res = await this.coll().updateOne(
      { _id: ID, $or: [{ lastAttemptAt: { $exists: false } }, { lastAttemptAt: { $lte: before } }] },
      { $set: { lastAttemptAt: now } },
    );
    return res.modifiedCount === 1;
  }

  async recordResult(result: TelemetryResult): Promise<void> {
    await this.coll().updateOne({ _id: ID }, { $set: { lastResult: result } });
  }
}
