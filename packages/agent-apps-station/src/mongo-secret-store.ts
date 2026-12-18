/**
 * The Teros Station's Secret Store, over the Teros database.
 *
 * Every value is encrypted with `auth/encryption.ts` (AES-256-GCM) under the
 * Teros system key, one ciphertext per key, with the scope and the key name as
 * additional authenticated data: a value copied to another Station, Workspace,
 * Installation or key does not decrypt. Key names are stored hex-encoded so any
 * name is a safe field name.
 *
 * - Installation secrets: `agent_app_installation_secrets`, one document per
 *   Installation, carrying `workspaceId` (workspace data).
 * - System secrets and the link-signing secret: `agent_app_station_secrets`,
 *   one document per Station and App, and one per Station.
 *
 * Who may set what is the Station's business: only the Station Operator sets
 * system secrets (agentapps spec STADMIN); nothing else in Teros writes here.
 */

import type {
  InstallationSecretScope,
  SecretStore,
  StationSecretScope,
  SystemSecretScope,
} from '@agentapps/station';
import type { Db, Document, Filter } from 'mongodb';
import { decrypt, encrypt } from '../../backend/src/auth/encryption';
import type { EncryptedData } from '../../backend/src/auth/types';
import { COLLECTIONS } from '../../backend/src/db/collections';
import { ensureIndexesFor } from '../../backend/src/db/indexes';

type EncryptedRecord = Record<string, EncryptedData>;

const hexOf = (key: string): string => Buffer.from(key, 'utf8').toString('hex');
const keyOf = (hex: string): string => Buffer.from(hex, 'hex').toString('utf8');

/**
 * `SecretStore` of `@agentapps/station` over MongoDB, encrypted at rest.
 *
 * @spec AASTN-REQ-2
 */
export class MongoSecretStore implements SecretStore {
  /** `key` is the 32-byte Teros system encryption key. */
  constructor(
    private readonly db: Db,
    private readonly key: Buffer,
  ) {}

  /** Create the indexes the store relies on (declared in the backend's index registry). */
  async ensureIndexes(): Promise<void> {
    await ensureIndexesFor(this.db, [
      COLLECTIONS.agentAppInstallationSecrets,
      COLLECTIONS.agentAppStationSecrets,
    ]);
  }

  private get installations() {
    return this.db.collection(COLLECTIONS.agentAppInstallationSecrets);
  }

  private get station() {
    return this.db.collection(COLLECTIONS.agentAppStationSecrets);
  }

  private static systemFilter(scope: SystemSecretScope): Filter<Document> {
    return { _stationId: scope.stationId, kind: 'system', appId: scope.appId };
  }

  private static installationFilter(scope: InstallationSecretScope): Filter<Document> {
    return {
      workspaceId: scope.workspaceId,
      _stationId: scope.stationId,
      installationId: scope.installationId,
    };
  }

  private static systemAad(scope: SystemSecretScope, key: string): string {
    return JSON.stringify(['system', scope.stationId, scope.appId, key]);
  }

  private static installationAad(scope: InstallationSecretScope, key: string): string {
    return JSON.stringify([
      'installation',
      scope.stationId,
      scope.workspaceId,
      scope.installationId,
      key,
    ]);
  }

  private static linkAad(scope: StationSecretScope): string {
    return JSON.stringify(['link', scope.stationId]);
  }

  private open(record: EncryptedRecord | undefined, aad: (key: string) => string) {
    const out: Record<string, string> = {};
    for (const [hex, value] of Object.entries(record ?? {})) {
      const key = keyOf(hex);
      out[key] = decrypt(value, this.key, aad(key)) as string;
    }
    return out;
  }

  private sealed(secrets: Record<string, string>, aad: (key: string) => string): Document {
    const fields: Document = {};
    for (const [key, value] of Object.entries(secrets)) {
      fields[`secrets.${hexOf(key)}`] = encrypt(value, this.key, aad(key));
    }
    return fields;
  }

  private async merge(
    collection: ReturnType<Db['collection']>,
    filter: Filter<Document>,
    fields: Document,
  ): Promise<void> {
    const now = new Date();
    await collection.updateOne(
      filter,
      { $set: { ...fields, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true },
    );
  }

  private async unset(
    collection: ReturnType<Db['collection']>,
    filter: Filter<Document>,
    keys: string[],
  ): Promise<string[]> {
    if (keys.length === 0) return [];
    const unset: Document = {};
    for (const key of keys) unset[`secrets.${hexOf(key)}`] = '';
    const before = await collection.findOneAndUpdate(
      filter,
      { $unset: unset, $set: { updatedAt: new Date() } },
      { returnDocument: 'before' },
    );
    const had = (before?.secrets ?? {}) as EncryptedRecord;
    return keys.filter((key, i) => keys.indexOf(key) === i && Object.hasOwn(had, hexOf(key)));
  }

  async getSystemSecrets(scope: SystemSecretScope): Promise<Record<string, string>> {
    const doc = await this.station.findOne(MongoSecretStore.systemFilter(scope));
    return this.open(doc?.secrets, (key) => MongoSecretStore.systemAad(scope, key));
  }

  async setSystemSecrets(scope: SystemSecretScope, secrets: Record<string, string>): Promise<void> {
    await this.merge(
      this.station,
      MongoSecretStore.systemFilter(scope),
      this.sealed(secrets, (key) => MongoSecretStore.systemAad(scope, key)),
    );
  }

  removeSystemSecrets(scope: SystemSecretScope, keys: string[]): Promise<string[]> {
    return this.unset(this.station, MongoSecretStore.systemFilter(scope), keys);
  }

  async getInstallationSecrets(scope: InstallationSecretScope): Promise<Record<string, string>> {
    const doc = await this.installations.findOne(MongoSecretStore.installationFilter(scope));
    return this.open(doc?.secrets, (key) => MongoSecretStore.installationAad(scope, key));
  }

  async setInstallationSecrets(
    scope: InstallationSecretScope,
    secrets: Record<string, string>,
  ): Promise<void> {
    await this.merge(
      this.installations,
      MongoSecretStore.installationFilter(scope),
      this.sealed(secrets, (key) => MongoSecretStore.installationAad(scope, key)),
    );
  }

  removeInstallationSecrets(scope: InstallationSecretScope, keys: string[]): Promise<string[]> {
    return this.unset(this.installations, MongoSecretStore.installationFilter(scope), keys);
  }

  async getLinkSigningSecret(scope: StationSecretScope): Promise<string | null> {
    const doc = await this.station.findOne({ _stationId: scope.stationId, kind: 'link' });
    if (!doc) return null;
    return decrypt(doc.secret as EncryptedData, this.key, MongoSecretStore.linkAad(scope)) as string;
  }

  async setLinkSigningSecret(scope: StationSecretScope, secret: string): Promise<void> {
    const now = new Date();
    await this.station.updateOne(
      { _stationId: scope.stationId, kind: 'link' },
      {
        $set: { secret: encrypt(secret, this.key, MongoSecretStore.linkAad(scope)), updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true },
    );
  }

  async removeLinkSigningSecret(scope: StationSecretScope): Promise<boolean> {
    const result = await this.station.deleteOne({ _stationId: scope.stationId, kind: 'link' });
    return result.deletedCount > 0;
  }
}
