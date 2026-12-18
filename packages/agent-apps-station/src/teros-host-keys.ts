/**
 * The Teros backend as a delegating Host in every workspace the Teros Station
 * serves, from the one Teros token of the settings.
 *
 * Under agentapps STADMIN an API Key belongs to one Workspace, and a Session
 * runs only in the Workspace of the key that opens it; a Station Operator's key
 * belongs to none and opens no Session. Teros is multi-workspace and holds one
 * token. So the Teros Station answers, for each Teros workspace, one API Key
 * derived from that token: `aak_` + HMAC-SHA256(token, `teros-host:<workspaceId>`).
 * Every one of them is the Principal `teros`, marked `delegates: true`
 * (agentapps HOSTAPPR, delegating keys), in its workspace. The backend derives the same
 * key for the workspace of the app it calls. Nothing is stored: the keys exist
 * exactly for the workspaces Teros has, and changing the token changes them all.
 */

import { createHmac } from 'node:crypto';
import type { ApiKeyRecord } from '@agentapps/protocol';
import { type ApiKeyStore, hashApiKey } from '@agentapps/station';

/** The Principal of the Teros backend in the Teros Station. */
export const TEROS_HOST_PRINCIPAL = 'teros';

/**
 * The Teros backend's API Key in one workspace.
 *
 * @spec AASTN-REQ-5
 */
export function terosHostKey(token: string, workspaceId: string): string {
  return `aak_${createHmac('sha256', token).update(`teros-host:${workspaceId}`).digest('hex')}`;
}

/**
 * The Teros Station's API Keys: the Teros backend's, one per Teros workspace.
 * Keys are not created or revoked through the Station: they follow the token
 * and Teros's workspaces.
 *
 * @spec AASTN-REQ-5
 */
export class TerosHostKeys implements ApiKeyStore {
  private readonly hashes = new Map<string, string>();
  /** Fixed, so the records do not change between two reads. */
  private readonly since = new Date(0).toISOString();

  constructor(
    private readonly token: string,
    /** Every Teros workspace, as the Teros directory last read them. */
    private readonly workspaceIds: () => string[],
    private readonly refresh: () => Promise<void> = async () => {},
    private readonly minRefreshGapMs = 1_000,
  ) {}

  private refreshing: Promise<void> | null = null;
  private lastRefreshAt = 0;

  private refreshOnce(): Promise<void> {
    const wait = Math.max(0, this.lastRefreshAt + this.minRefreshGapMs - Date.now());
    this.refreshing ??= new Promise((resolve) => setTimeout(resolve, wait))
      .then(() => {
        this.lastRefreshAt = Date.now();
        return this.refresh();
      })
      .catch((err) => console.error('[TerosStation] reading workspaces from Teros failed:', err))
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }

  private workspaceOf(keyHash: string): string | undefined {
    return this.workspaceIds().find((id) => this.hashOf(id) === keyHash);
  }

  private hashOf(workspaceId: string): string {
    let hash = this.hashes.get(workspaceId);
    if (!hash) {
      hash = hashApiKey(terosHostKey(this.token, workspaceId));
      this.hashes.set(workspaceId, hash);
    }
    return hash;
  }

  private record(workspaceId: string): ApiKeyRecord {
    const keyHash = this.hashOf(workspaceId);
    return {
      id: `teros-host:${workspaceId}`,
      name: TEROS_HOST_PRINCIPAL,
      keyHash,
      prefix: terosHostKey(this.token, workspaceId).slice(0, 12),
      identity: { userId: TEROS_HOST_PRINCIPAL, workspaceId },
      principalId: TEROS_HOST_PRINCIPAL,
      createdAt: this.since,
      updatedAt: this.since,
      role: 'workspace-member',
      workspaceId,
      delegates: true,
    };
  }

  async getByHash(keyHash: string): Promise<ApiKeyRecord | null> {
    let workspaceId = this.workspaceOf(keyHash);
    if (!workspaceId) {
      await this.refreshOnce();
      workspaceId = this.workspaceOf(keyHash);
    }
    return workspaceId ? this.record(workspaceId) : null;
  }

  async getById(id: string): Promise<ApiKeyRecord | null> {
    const workspaceId = id.startsWith('teros-host:') ? id.slice('teros-host:'.length) : '';
    return this.workspaceIds().includes(workspaceId) ? this.record(workspaceId) : null;
  }

  async list(filter?: { userId?: string }): Promise<ApiKeyRecord[]> {
    if (filter?.userId && filter.userId !== TEROS_HOST_PRINCIPAL) return [];
    return this.workspaceIds().map((id) => {
      const { keyHash: _, ...rest } = this.record(id);
      return rest as ApiKeyRecord;
    });
  }

  async create(): Promise<void> {
    throw new Error('The Teros Station has no API Keys but the Teros backend’s, derived from its token');
  }

  async revoke(): Promise<boolean> {
    throw new Error('The Teros backend’s keys follow its token; change the token to revoke them');
  }
}
