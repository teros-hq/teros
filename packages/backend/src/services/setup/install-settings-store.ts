import type { Db } from 'mongodb';
import { decrypt, encrypt } from '../../auth/encryption';
import { COLLECTIONS, collection } from '../../db';
import type { InstallSettingsSource, SettingKind } from '../../secrets/install-settings';

export interface InstallSettingDocument {
  _id: string;
  kind: SettingKind;
  name: string;
  data: string;
  iv: string;
  tag: string;
  keyVersion?: number;
  updatedAt: Date;
  updatedBy: string;
}

export type SystemKeyProvider = (version: number) => Buffer;

export interface OAuthAppInfo {
  provider: string;
  keys: string[];
}

export const OAUTH_CLIENT_PREFIX = 'oauth-client.';

export function oauthClientSettingName(provider: string): string {
  return `${OAUTH_CLIENT_PREFIX}${provider}`;
}

export function appSecretsFromProviderClient(
  client: Record<string, any> | undefined,
  keys: string[],
): Record<string, string> | undefined {
  if (!client?.CLIENT_ID) return undefined;
  const values: Record<string, string> = {
    CLIENT_ID: String(client.CLIENT_ID),
    CLIENT_SECRET: String(client.CLIENT_SECRET ?? ''),
    REDIRECT_URIS: client.REDIRECT_URI ? JSON.stringify([String(client.REDIRECT_URI)]) : '',
  };
  return Object.fromEntries(keys.filter((k) => k in values).map((k) => [k, values[k]]));
}

function settingId(kind: SettingKind, name: string): string {
  return `${kind}:${name}`;
}

function aad(kind: SettingKind, name: string): string {
  return `teros:install-settings:${kind}:${name}`;
}

export class InstallSettingsStore implements InstallSettingsSource {
  private cache = new Map<string, Record<string, any>>();
  private loaded = false;
  private oauthApps = new Map<string, OAuthAppInfo>();

  constructor(
    private readonly db: Db,
    private readonly systemKey: SystemKeyProvider,
    private readonly currentKeyVersion: () => number = () => 1,
  ) {}

  private coll() {
    return collection<InstallSettingDocument>(this.db, COLLECTIONS.installSettings);
  }

  isLoaded(): boolean {
    return this.loaded;
  }

  async load(): Promise<void> {
    const docs = await this.coll().find({}).toArray();
    const next = new Map<string, Record<string, any>>();
    for (const doc of docs) {
      try {
        const sealed = { data: doc.data, iv: doc.iv, tag: doc.tag };
        next.set(doc._id, decrypt(sealed, this.systemKey(doc.keyVersion ?? 1), aad(doc.kind, doc.name)));
      } catch {
        console.error(`[install-settings] cannot decrypt '${doc._id}': skipped (was it saved with another encryption key?)`);
      }
    }
    this.cache = next;
    this.loaded = true;
  }

  setOAuthApps(apps: Map<string, OAuthAppInfo>): void {
    this.oauthApps = apps;
  }

  rememberOAuthApp(mcaId: string, info: OAuthAppInfo): void {
    this.oauthApps.set(mcaId, info);
  }

  get(kind: SettingKind, name: string): Record<string, any> | undefined {
    const own = this.cache.get(settingId(kind, name));
    if (own || kind !== 'mca') return own;
    const app = this.oauthApps.get(name);
    if (!app) return undefined;
    return appSecretsFromProviderClient(this.cache.get(settingId('system', oauthClientSettingName(app.provider))), app.keys);
  }

  getOwn(kind: SettingKind, name: string): Record<string, any> | undefined {
    return this.cache.get(settingId(kind, name));
  }

  async save(kind: SettingKind, name: string, values: Record<string, any>, userId: string): Promise<void> {
    const keyVersion = this.currentKeyVersion();
    const sealed = encrypt(values, this.systemKey(keyVersion), aad(kind, name));
    const id = settingId(kind, name);
    await this.coll().updateOne(
      { _id: id },
      {
        $set: { kind, name, data: sealed.data, iv: sealed.iv, tag: sealed.tag, keyVersion, updatedAt: new Date(), updatedBy: userId },
      },
      { upsert: true },
    );
    this.cache.set(id, { ...values });
  }

  async clear(kind: SettingKind, name: string): Promise<void> {
    const id = settingId(kind, name);
    await this.coll().deleteOne({ _id: id });
    this.cache.delete(id);
  }
}
