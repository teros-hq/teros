/**
 * The Teros Station's Bindings, in the Teros database.
 *
 * A Binding says which Installation fulfils a requirement of another: one
 * target, named, and nothing else (agentapps INTENT-REQ-2). `@agentapps/station`
 * reads Bindings synchronously, so the store answers from what it last read and
 * writes through: a change is in memory at once and in MongoDB right after.
 * It reads again with the Installations (`refresh`).
 *
 * @spec AASTN-REQ-13
 */

import type { BindingStore, StationBinding } from '@agentapps/station';
import type { Db } from 'mongodb';

export const BINDINGS_COLLECTION = 'agent_apps_bindings';

export class MongoBindingStore implements BindingStore {
  private bindings: StationBinding[] = [];

  constructor(
    private readonly db: Db,
    private readonly stationId: string,
  ) {}

  private get collection() {
    return this.db.collection(BINDINGS_COLLECTION);
  }

  async ensureIndexes(): Promise<void> {
    await this.collection.createIndex(
      { stationId: 1, installationId: 1, bindingName: 1 },
      { unique: true },
    );
  }

  /** Read every Binding of this Station from MongoDB. */
  async refresh(): Promise<void> {
    const docs = await this.collection
      .find({ stationId: this.stationId }, { projection: { _id: 0, stationId: 0 } })
      .toArray();
    this.bindings = docs.map((d) => ({
      installationId: d.installationId as string,
      bindingName: d.bindingName as string,
      targetInstallationId: d.targetInstallationId as string,
      boundAt: d.boundAt as string,
    }));
  }

  list(): StationBinding[] {
    return this.bindings.map((b) => ({ ...b }));
  }

  set(binding: StationBinding): void {
    this.bindings = this.bindings.filter(
      (b) => !(b.installationId === binding.installationId && b.bindingName === binding.bindingName),
    );
    this.bindings.push({ ...binding });
    this.write(
      this.collection.replaceOne(
        { stationId: this.stationId, installationId: binding.installationId, bindingName: binding.bindingName },
        { stationId: this.stationId, ...binding },
        { upsert: true },
      ),
      `set ${binding.installationId}/${binding.bindingName}`,
    );
  }

  remove(installationId: string, bindingName: string): boolean {
    const before = this.bindings.length;
    this.bindings = this.bindings.filter(
      (b) => !(b.installationId === installationId && b.bindingName === bindingName),
    );
    this.write(
      this.collection.deleteOne({ stationId: this.stationId, installationId, bindingName }),
      `remove ${installationId}/${bindingName}`,
    );
    return this.bindings.length < before;
  }

  removeAllFor(installationId: string): void {
    this.bindings = this.bindings.filter(
      (b) => b.installationId !== installationId && b.targetInstallationId !== installationId,
    );
    this.write(
      this.collection.deleteMany({
        stationId: this.stationId,
        $or: [{ installationId }, { targetInstallationId: installationId }],
      }),
      `remove all of ${installationId}`,
    );
  }

  /** Writes still under way, for tests and shutdown. */
  private pending = new Set<Promise<unknown>>();

  async flush(): Promise<void> {
    await Promise.all([...this.pending]);
  }

  private write(op: Promise<unknown>, what: string): void {
    const p = op
      .catch((err) => {
        console.error(`[TerosStation] writing a Binding failed (${what}):`, err);
      })
      .finally(() => this.pending.delete(p));
    this.pending.add(p);
  }
}
