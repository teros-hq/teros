/**
 * The Teros Station's Policies, over the Teros database.
 *
 * The Station is the single source of the permissions of the apps it serves
 * (AASTN): each Teros agent is a delegated Principal (`teros/<agentId>`) with
 * its own Policy, which must outlive a restart of the Station. One document
 * per Station and Principal in `agent_app_station_policies`.
 */

import type { Policy } from '@agentapps/protocol';
import type { PolicyStore } from '@agentapps/station';
import type { Db } from 'mongodb';
import { COLLECTIONS } from '../../backend/src/db/collections';
import { ensureIndexesFor } from '../../backend/src/db/indexes';

/**
 * `PolicyStore` of `@agentapps/station` over MongoDB.
 *
 * @spec AASTN-REQ-6
 */
export class MongoPolicyStore implements PolicyStore {
  constructor(
    private readonly db: Db,
    private readonly stationId: string,
  ) {}

  /** Create the indexes the store relies on (declared in the backend's index registry). */
  async ensureIndexes(): Promise<void> {
    await ensureIndexesFor(this.db, [COLLECTIONS.agentAppStationPolicies]);
  }

  private get policies() {
    return this.db.collection(COLLECTIONS.agentAppStationPolicies);
  }

  private static toPolicy(doc: Record<string, unknown>): Policy {
    const { _id, _stationId, ...policy } = doc;
    return policy as unknown as Policy;
  }

  async put(policy: Policy): Promise<void> {
    await this.policies.replaceOne(
      { _stationId: this.stationId, principalId: policy.principalId },
      { ...policy, _stationId: this.stationId },
      { upsert: true },
    );
  }

  async get(principalId: string): Promise<Policy | null> {
    const doc = await this.policies.findOne({ _stationId: this.stationId, principalId });
    return doc ? MongoPolicyStore.toPolicy(doc) : null;
  }

  async list(): Promise<Policy[]> {
    const docs = await this.policies.find({ _stationId: this.stationId }).toArray();
    return docs.map((doc) => MongoPolicyStore.toPolicy(doc));
  }

  async remove(principalId: string): Promise<boolean> {
    const result = await this.policies.deleteOne({ _stationId: this.stationId, principalId });
    return result.deletedCount > 0;
  }
}
