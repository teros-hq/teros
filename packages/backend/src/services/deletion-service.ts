/**
 * Deletion Service — one cascade per entity (INF-3).
 *
 * Every entity had several delete paths (two for agents, two for projects)
 * and each left different orphans: messages and sessions after a channel,
 * access grants and channels after an agent, the board and every task after
 * a project. This is now the only place that knows what an entity owns.
 *
 * Shape of every cascade: an idempotent sweep. Children are removed first
 * and the entity's own document LAST, so a crash midway leaves the entity in
 * place and simply re-running the delete finishes the job. (Cascades can be
 * large — a channel's messages — so they are not wrapped in one transaction.)
 *
 * Not deleted on purpose: usage and billing evidence (agent_usage_*,
 * llm_usage, tool_executions, voice_sessions, billing_*). References that
 * outlive the entity (a task linked to a channel, an API token's channel) are
 * unset instead of deleting the referencing document.
 *
 * Each removal goes through the deletion log.
 */

import { lstat, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Db, Document, Filter } from 'mongodb';
import type { DeletionReason } from '../models/deletion-log';
import { DeletionLogService } from './deletion-log-service';
import { deleteAgentAvatarObjects } from './platform-objects';
import { handOverInstanceProviders } from './instance-providers';
import { stationAccessFor, type StationAppRef } from './station-access'
import { COLLECTIONS } from '../db/collections'
import { collection } from '../db/helpers'
import { dropAskersOfChannel } from './app-requests/app-request-lifecycle'
import { closeDecisionsOfChannel } from './decisions/decision-lifecycle'
import { createLogger } from '../lib/logger'
import { BINDINGS_COLLECTION, stationDataDb } from './agent-apps-bindings'

const log = createLogger('DeletionService');

interface Step {
  collection: string;
  filter: Filter<Document>;
  /** Instead of deleting matching documents, unset this field on them */
  unset?: string;
  db?: Db;
}

export interface StationStorage {
  stationDatabase?: string;
  objectStoragePath: string;
  volumesBasePath: string;
}

const STATION_STORAGE_PREFIX = 'agent_app_storage_';
const KEYED_DOCUMENTS = 'agent_app_documents';
const STATION_OBJECT_DIR = 'stations';
const RESERVED_OBJECT_DIRS = new Set([STATION_OBJECT_DIR, '_platform']);

function isStrictlyInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

async function confinedTo(root: string, path: string): Promise<boolean> {
  const target = resolve(path);
  if (!isStrictlyInside(root, target)) return false;
  const realRoot = await realpath(root).catch(() => null);
  const realParent = await realpath(dirname(target)).catch(() => null);
  return realRoot !== null && realParent !== null && isStrictlyInside(realRoot, join(realParent, basename(target)));
}

function safeSegment(id: string): boolean {
  return id !== '' && id !== '.' && id !== '..' && !/[/\\\0]/.test(id);
}

/** collection → documents deleted (or updated, for unset steps) */
export type CascadeReport = Record<string, number>;

/** The account owns shared workspaces where other people still work. */
/**
 * The message ends with ": <id>, <id>" — the app reads the blocking workspace
 * ids from there (DeleteAccountDialog), pinned by account-deletion.test.ts.
 */
export class AccountDeletionBlockedError extends Error {
  constructor(readonly workspaceIds: string[]) {
    super(
      `Transfer or delete these shared workspaces first (they have other members): ${workspaceIds.join(', ')}`,
    );
  }
}

interface CascadeContext {
  reason: DeletionReason;
  actor: string;
  trigger: string;
  metadata?: Record<string, unknown>;
}

export class DeletionService {
  private readonly deletionLog: DeletionLogService;

  constructor(
    private readonly db: Db,
    private stationStorage?: StationStorage,
  ) {
    this.deletionLog = new DeletionLogService(db);
  }

  private async storage(): Promise<StationStorage> {
    if (!this.stationStorage) {
      const { config } = await import('../config');
      this.stationStorage = {
        stationDatabase: config.agentApps.stationDatabase,
        objectStoragePath: config.agentApps.objectStoragePath,
        volumesBasePath: config.volumes.basePath,
      };
    }
    return this.stationStorage;
  }

  /**
   * A conversation and everything that only exists for it. Its open decisions
   * are closed with a clear outcome, not deleted.
   * @spec DECI-REQ-16
   */
  async deleteChannel(channelId: string, actor: string, trigger = 'channel.delete'): Promise<CascadeReport> {
    const closed = await closeDecisionsOfChannel(this.db, channelId, actor, new Date());
    const asked = await dropAskersOfChannel(this.db, channelId, new Date());
    const report = await this.run({ reason: 'channel_close', actor, trigger, metadata: { channelId } }, this.channelSteps(channelId));
    if (closed > 0) report['decisions.closed'] = closed;
    if (asked > 0) report['app_requests.askers'] = asked;
    return report;
  }

  /** An agent, its conversations, its grants and what targets it. */
  async deleteAgent(agentId: string, actor: string, trigger = 'agent.delete'): Promise<CascadeReport> {
    const report: CascadeReport = {};
    const channels = await this.db
      .collection('channels')
      .find({ agentId }, { projection: { channelId: 1 } })
      .toArray();
    for (const channel of channels) {
      merge(report, await this.deleteChannel(channel.channelId as string, actor, trigger));
    }

    await this.deleteAgentStationPolicy(agentId);

    merge(
      report,
      await this.run({ reason: 'agent_delete', actor, trigger, metadata: { agentId } }, [
        { collection: 'agent_app_access', filter: { agentId } },
        { collection: 'agent_skill_access', filter: { agentId } },
        { collection: 'subscriptions_agent', filter: { agentId } },
        // A starter's lifetime is bounded by its target's (TER-650/G7)
        { collection: 'automate_starters', filter: { 'action.agentId': agentId } },
        { collection: 'agents', filter: { agentId } },
      ]),
    );
    // The avatars uploaded for the agent end with it (OBJ-REQ-7): files,
    // stored variants and records.
    await deleteAgentAvatarObjects(this.db, agentId);
    return report;
  }

  /**
   * An agent with access to an app a Station serves has a Policy there: it
   * goes with the agent (AASTN-REQ-6).
   *
   * @spec AASTN-REQ-6
   */
  private async deleteAgentStationPolicy(agentId: string): Promise<void> {
    const grants = await collection(this.db, COLLECTIONS.agentAppAccess)
      .find({ agentId }, { projection: { appId: 1 } })
      .toArray();
    if (grants.length === 0) return;
    const apps = await collection(this.db, COLLECTIONS.apps)
      .find({ appId: { $in: grants.map((g) => g.appId) } }, { projection: { _id: 0, appId: 1, mcaId: 1, name: 1, ownerId: 1 } })
      .toArray();
    for (const app of apps) {
      const station = stationAccessFor(app.mcaId as string);
      if (station) {
        // One Policy per agent: deleting it once removes every Rule it had.
        await station.deleteAgentPolicy(agentId, app as unknown as StationAppRef);
        return;
      }
    }
  }

  /**
   * A workspace and everything in it: agents, channels, apps, members.
   * The old board collections (`projects`, `boards`, `tasks`,
   * `agent_project_relationships`) are not touched: after the unified task tree
   * nothing reads or writes them (UTT-REQ-1).
   * @spec DECI-REQ-16
   */
  async deleteWorkspace(workspaceId: string, actor: string, trigger = 'workspace.delete'): Promise<CascadeReport> {
    const report: CascadeReport = {};
    const ids = async (col: string, field: string) =>
      (await this.db.collection(col).find({ workspaceId }, { projection: { [field]: 1 } }).toArray()).map(
        (d) => d[field] as string,
      );

    for (const agentId of await ids('agents', 'agentId')) {
      merge(report, await this.deleteAgent(agentId, actor, trigger));
    }
    for (const channelId of await ids('channels', 'channelId')) {
      merge(report, await this.deleteChannel(channelId, actor, trigger));
    }

    const ctx: CascadeContext = { reason: 'other', actor, trigger, metadata: { workspaceId } };
    merge(report, await this.deleteStationData(workspaceId, ctx));
    merge(report, await this.deleteWorkspaceVolume(workspaceId, ctx));

    merge(
      report,
      await this.run(ctx, [
        // apps.ownerId is the workspaceId
        { collection: 'apps', filter: { ownerId: workspaceId } },
        { collection: 'agent_app_installations', filter: { workspaceId } },
        { collection: 'skills', filter: { workspaceId } },
        { collection: 'automate_starters', filter: { workspaceId } },
        { collection: 'app_requests', filter: { workspaceId } },
        { collection: 'decisions', filter: { workspaceId } },
        { collection: 'decision_topics', filter: { workspaceId } },
        { collection: 'workspace_members', filter: { workspaceId } },
        // Saved scrollback of sleeping terminals
        { collection: 'terminal_sleeping_sessions', filter: { workspaceId } },
        { collection: 'workspaces', filter: { workspaceId } },
      ]),
    );
    return report;
  }

  /**
   * Delete an account (GDPR erasure — GOV-3/GOV-6).
   *
   * - Refuses while the user owns shared workspaces with other active members
   *   (their colleagues' data is not the user's to erase): transfer first.
   * - Owned workspaces (private, or shared with nobody else) go with their
   *   whole content; global agents too; the user's personal (non-shared)
   *   channels elsewhere; their memberships.
   * - Credentials and access: sessions, API tokens, identities, stored app
   *   credentials, providers, and the user's encryption key — deleting it
   *   crypto-shreds anything still encrypted with it.
   * - Kept for accounting: invoices and subscription history (the active
   *   subscription is ended). The users document stays as a pseudonymised
   *   tombstone (same userId, which billing references); its email becomes
   *   deleted+<userId>@deleted.invalid, so the address can register again.
   * - audit_logs / email_audit_log lose the user's IP, user agent and email.
   */
  async deleteUser(userId: string, actor: string, trigger = 'account.delete'): Promise<CascadeReport> {
    const user = await this.db.collection('users').findOne({ userId });
    const email = (user?.profile?.email as string | undefined)?.toLowerCase();

    const owned = await this.db
      .collection('workspaces')
      .find({ ownerId: userId }, { projection: { workspaceId: 1, type: 1 } })
      .toArray();
    const blocked: string[] = [];
    for (const ws of owned) {
      const others = await this.db
        .collection('workspace_members')
        .countDocuments({ workspaceId: ws.workspaceId, userId: { $ne: userId }, status: { $ne: 'pending' } });
      if (ws.type !== 'private' && others > 0) blocked.push(ws.workspaceId as string);
    }
    if (blocked.length > 0) throw new AccountDeletionBlockedError(blocked);
    await handOverInstanceProviders(this.db, userId);

    const report: CascadeReport = {};
    for (const ws of owned) {
      merge(report, await this.deleteWorkspace(ws.workspaceId as string, actor, trigger));
    }
    const globalAgents = await this.db
      .collection('agents')
      .find({ ownerId: userId, workspaceId: { $exists: false } }, { projection: { agentId: 1 } })
      .toArray();
    for (const agent of globalAgents) {
      merge(report, await this.deleteAgent(agent.agentId as string, actor, trigger));
    }
    // Their personal conversations in other people's workspaces; shared ones
    // belong to the team and stay
    const personalChannels = await this.db
      .collection('channels')
      .find({ userId, scope: { $ne: 'shared' } }, { projection: { channelId: 1 } })
      .toArray();
    for (const channel of personalChannels) {
      merge(report, await this.deleteChannel(channel.channelId as string, actor, trigger));
    }

    const userCtx: CascadeContext = { reason: 'user_delete', actor, trigger, metadata: { userId } };
    merge(report, await this.deleteStationData(userId, userCtx));

    const now = new Date();
    merge(
      report,
      await this.run(userCtx, [
        { collection: 'apps', filter: { ownerId: userId, ownerType: 'user' } },
        { collection: 'workspace_members', filter: { userId } },
        { collection: 'user_sessions', filter: { userId } },
        { collection: 'api_tokens', filter: { userId } },
        { collection: 'user_identities', filter: { userId } },
        { collection: 'user_credentials', filter: { userId } },
        { collection: 'app_requests', filter: { userId } },
        { collection: 'app_user_auth', filter: { userId } },
        { collection: 'user_providers', filter: { userId } },
        { collection: 'oauth_states', filter: { userId } },
        { collection: 'mca_oauth_states', filter: { userId } },
        { collection: 'email_verifications', filter: { userId } },
        { collection: 'user_desktop_state', filter: { userId } },
        { collection: 'feature_flag_overrides', filter: { targetType: 'user', targetId: userId } },
        // Crypto-shredding: without the key, any leftover ciphertext is unreadable
        { collection: 'user_encryption_keys', filter: { userId } },
      ]),
    );

    // Per-user credentials embedded in shared apps (apps.userAuth.<userId>)
    const apps = await this.db
      .collection('apps')
      .updateMany({ [`userAuth.${userId}`]: { $exists: true } }, { $unset: { [`userAuth.${userId}`]: '' } });
    if (apps.modifiedCount > 0) report['apps.userAuth'] = apps.modifiedCount;

    await this.db
      .collection('billing_subscriptions')
      .updateMany(
        { userId, status: 'active' },
        { $set: { status: 'ended', endDate: now, cancelAtPeriodEnd: false, updatedAt: now } },
      );

    const pseudonym = `deleted+${userId}@deleted.invalid`;
    await this.db.collection('audit_logs').updateMany(
      { $or: [{ actorUserId: userId }, { targetUserId: userId }] },
      { $unset: { ip: '', userAgent: '', 'detail.email': '' } },
    );
    if (email) {
      await this.db.collection('email_audit_log').updateMany({ to: email }, { $set: { to: pseudonym } });
    }

    await this.db.collection('users').updateOne(
      { userId },
      {
        $set: {
          'profile.email': pseudonym,
          'profile.displayName': 'Deleted user',
          status: 'suspended',
          emailVerified: false,
          deletedAt: now,
          updatedAt: now,
        },
        $unset: { 'profile.avatarUrl': '', 'profile.description': '', mfa: '' },
      },
    );
    report.users = 1;
    return report;
  }

  private async deleteStationData(ownerId: string, ctx: CascadeContext): Promise<CascadeReport> {
    const storage = await this.storage();
    const installationIds = await this.installationIdsOf(ownerId);
    const report: CascadeReport = {};
    for (const db of this.stationDbs(storage)) {
      const prefix = db === this.db ? '' : `${db.databaseName}.`;
      const stationObjects = { workspaceId: ownerId, _stationId: { $exists: true } };
      const objects = await collection(db, COLLECTIONS.agentAppObjects)
        .find(stationObjects, { projection: { path: 1 } })
        .toArray();
      let files = 0;
      for (const object of objects) {
        if (await this.removeStationObjectFile(storage.objectStoragePath, object.path, ownerId)) files++;
      }
      if (files > 0) report[`${prefix}objects.files`] = files;

      const storageCollections = (
        await db.listCollections({ name: { $regex: `^${STATION_STORAGE_PREFIX}` } }, { nameOnly: true }).toArray()
      ).map((c) => c.name);
      const steps: Step[] = [
        { db, collection: COLLECTIONS.agentAppObjects, filter: stationObjects },
        { db, collection: KEYED_DOCUMENTS, filter: { workspaceId: ownerId } },
        ...storageCollections.map((name) => ({ db, collection: name, filter: { workspaceId: ownerId, _stationId: { $exists: true } } })),
        { db, collection: COLLECTIONS.agentAppInstallationSecrets, filter: { workspaceId: ownerId } },
      ];
      if (installationIds.length > 0) {
        steps.push({
          db,
          collection: BINDINGS_COLLECTION,
          filter: { $or: [{ installationId: { $in: installationIds } }, { targetInstallationId: { $in: installationIds } }] },
        });
      }
      if (installationIds.length > 0 && db === this.db) {
        steps.push(
          ...storageCollections.map((name) => ({
            db,
            collection: name,
            filter: { _installationId: { $in: installationIds }, _stationId: { $exists: false } },
          })),
          {
            db,
            collection: COLLECTIONS.agentAppObjects,
            filter: { installationId: { $in: installationIds }, _stationId: { $exists: false } },
          },
        );
      }
      for (const [key, n] of Object.entries(await this.run(ctx, steps))) report[`${prefix}${key}`] = n;
    }
    const dirs = await this.removeObjectDirs(storage.objectStoragePath, ownerId, installationIds);
    if (dirs > 0) report['objects.dirs'] = dirs;
    return report;
  }

  private async deleteWorkspaceVolume(workspaceId: string, ctx: CascadeContext): Promise<CascadeReport> {
    const workspaces = collection(this.db, COLLECTIONS.workspaces);
    const workspace = await workspaces.findOne({ workspaceId }, { projection: { volumeId: 1 } });
    const volumeId = workspace?.volumeId;
    if (typeof volumeId !== 'string' || !safeSegment(volumeId)) return {};
    if ((await workspaces.countDocuments({ volumeId, workspaceId: { $ne: workspaceId } })) > 0) {
      log.warn({ workspaceId, volumeId }, 'Volume shared with another workspace: kept');
      return {};
    }
    const { volumesBasePath } = await this.storage();
    const expected = resolve(join(volumesBasePath, 'workspaces', volumeId));
    const volume = await collection(this.db, COLLECTIONS.volumes).findOne({ volumeId }, { projection: { hostPath: 1 } });
    const hostPath = typeof volume?.hostPath === 'string' ? resolve(volume.hostPath) : expected;
    if (hostPath !== expected) {
      log.warn({ workspaceId, volumeId }, 'Volume outside the volumes directory: kept');
      return {};
    }
    const report: CascadeReport = {};
    const present = await lstat(hostPath).then(() => true, () => false);
    if (present) {
      if (!(await confinedTo(volumesBasePath, hostPath))) {
        log.warn({ workspaceId, volumeId }, 'Volume resolves outside the volumes directory: kept');
        return {};
      }
      await rm(hostPath, { recursive: true, force: true });
      report['volumes.files'] = 1;
    }
    merge(report, await this.run(ctx, [{ collection: COLLECTIONS.volumes, filter: { volumeId } }]));
    return report;
  }

  private stationDbs(storage: StationStorage): Db[] {
    const own = stationDataDb(this.db, storage.stationDatabase);
    return own.databaseName === this.db.databaseName ? [this.db] : [this.db, own];
  }

  private async installationIdsOf(ownerId: string): Promise<string[]> {
    const apps = await collection(this.db, COLLECTIONS.apps).find({ ownerId }, { projection: { appId: 1 } }).toArray();
    const installs = await collection(this.db, COLLECTIONS.agentAppInstallations)
      .find({ workspaceId: ownerId }, { projection: { installationId: 1 } })
      .toArray();
    const ids = [...apps.map((a) => a.appId), ...installs.map((i) => i.installationId)];
    return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))];
  }

  private async removeStationObjectFile(root: string, path: unknown, ownerId: string): Promise<boolean> {
    if (typeof path !== 'string' || !isAbsolute(path)) return false;
    const target = resolve(path);
    if (basename(dirname(dirname(target))) !== ownerId) return false;
    if (!(await confinedTo(root, target))) {
      log.warn({ ownerId }, 'Object file outside the objects directory: kept');
      return false;
    }
    await rm(target, { force: true });
    return true;
  }

  private async removeObjectDirs(root: string, ownerId: string, installationIds: string[]): Promise<number> {
    const dirs: string[] = [];
    if (safeSegment(ownerId)) {
      const stations = await readdir(join(root, STATION_OBJECT_DIR), { withFileTypes: true }).catch(() => []);
      for (const station of stations) {
        if (station.isDirectory()) dirs.push(join(root, STATION_OBJECT_DIR, station.name, ownerId));
      }
    }
    for (const id of installationIds) {
      const name = id.replace(/[^a-zA-Z0-9_-]/g, '_');
      if (!RESERVED_OBJECT_DIRS.has(name)) dirs.push(join(root, name));
    }
    let removed = 0;
    for (const dir of dirs) {
      if (!(await confinedTo(root, dir))) continue;
      const existed = await readdir(dir).then(() => true, () => false);
      await rm(dir, { recursive: true, force: true });
      if (existed) removed++;
    }
    return removed;
  }

  private channelSteps(channelId: string): Step[] {
    return [
      { collection: 'channel_messages', filter: { channelId } },
      { collection: 'channel_reads', filter: { channelId } },
      // LLM-side history of the conversation (session id = channel id)
      { collection: 'session_messages', filter: { sessionId: channelId } },
      { collection: 'compactions', filter: { sessionId: channelId } },
      { collection: 'sessions', filter: { id: channelId } },
      { collection: 'message_feedback', filter: { conversationId: channelId } },
      {
        collection: 'channel_subscriptions',
        filter: { $or: [{ subscriberChannelId: channelId }, { observedChannelId: channelId }] },
      },
      { collection: 'subscriptions_channel', filter: { channelId } },
      { collection: 'subscriptions_correlation', filter: { channelId } },
      { collection: 'board_subscriptions', filter: { channelId } },
      // A starter must not keep firing into a channel that no longer exists (TER-650/G7)
      { collection: 'automate_starters', filter: { 'action.channelId': channelId } },
      // Legacy placeholder rows (MOD-2)
      { collection: 'agent_configs', filter: { channelId } },
      { collection: 'api_tokens', filter: { channelId }, unset: 'channelId' },
      { collection: 'channels', filter: { channelId } },
    ];
  }

  private async run(ctx: CascadeContext, steps: Step[]): Promise<CascadeReport> {
    const report: CascadeReport = {};

    for (const step of steps) {
      const db = step.db ?? this.db;
      const col = db.collection(step.collection);
      const logged = db === this.db ? step.collection : `${db.databaseName}.${step.collection}`;

      if (step.unset) {
        const res = await col.updateMany(step.filter, { $unset: { [step.unset]: '' } });
        if (res.modifiedCount > 0) report[`${step.collection}.${step.unset}`] = res.modifiedCount;
        continue;
      }

      const count = await col.countDocuments(step.filter);
      if (count === 0) continue;

      await this.deletionLog.logDeletion({
        collection: logged,
        filterSummary: JSON.stringify(step.filter),
        count,
        reason: ctx.reason,
        actor: ctx.actor,
        trigger: ctx.trigger,
        metadata: ctx.metadata,
        deleteFn: () => col.deleteMany(step.filter),
      });
      report[step.collection] = (report[step.collection] ?? 0) + count;
    }
    return report;
  }
}

function merge(into: CascadeReport, from: CascadeReport): void {
  for (const [key, n] of Object.entries(from)) into[key] = (into[key] ?? 0) + n;
}
