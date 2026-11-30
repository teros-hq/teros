/**
 * Builds the daily community telemetry report: versions, switches, counts and
 * catalogue names. Nothing a person typed or named goes into it.
 *
 * Activity is read from the conversation messages themselves because the
 * usage pipeline is not part of the public tree.
 *
 * @spec TELEM-REQ-8 TELEM-REQ-9 TELEM-REQ-10 TELEM-REQ-11 TELEM-NFR-1
 */

import type { Db, Document } from 'mongodb';
import { COLLECTIONS, type CollectionName, collection, notDeleted } from '../../db';

export const TELEMETRY_SCHEMA_VERSION = 1;
export const WINDOW_MS = 24 * 60 * 60 * 1000;

const QUERY_LIMIT_MS = 5000;
const MAX_ACTIVE_CONVERSATIONS = 2000;
const MAX_NAMES = 60;
const CODE = /^[a-z0-9_.-]{1,40}$/i;

export type SizeRange = '0' | '1' | '2-5' | '6-20' | '21-100' | '101-1000' | '1001+';
export type CpuRange = '1-2' | '3-4' | '5-8' | '9-16' | '17+';
export type MemoryRange = '<4' | '4-8' | '8-16' | '16-32' | '32+';

export function sizeRange(n: number): SizeRange {
  if (n <= 0) return '0';
  if (n === 1) return '1';
  if (n <= 5) return '2-5';
  if (n <= 20) return '6-20';
  if (n <= 100) return '21-100';
  if (n <= 1000) return '101-1000';
  return '1001+';
}

export function cpuRange(n: number): CpuRange {
  if (n <= 2) return '1-2';
  if (n <= 4) return '3-4';
  if (n <= 8) return '5-8';
  if (n <= 16) return '9-16';
  return '17+';
}

export function memoryRange(bytes: number): MemoryRange {
  const gb = bytes / 1024 ** 3;
  if (gb < 4) return '<4';
  if (gb < 8) return '4-8';
  if (gb < 16) return '8-16';
  if (gb < 32) return '16-32';
  return '32+';
}

/** "7.0.14" → "7.0"; anything that is not a version → null. */
export function majorMinor(version: unknown): string | null {
  const match = typeof version === 'string' ? /^v?(\d+)\.(\d+)/.exec(version.trim()) : null;
  return match ? `${match[1]}.${match[2]}` : null;
}

export interface AppCalls {
  calls: number;
  errors: number;
}

export interface TelemetryReport {
  schemaVersion: 1;
  installId: string;
  sentAt: string;
  window: { start: string; end: string };
  install: {
    version: string | null;
    edition: 'community';
    imageTag: string | null;
    installedOn: string | null;
    uptimeHours: number;
    os: string;
    arch: string;
    hardware: { cpus: CpuRange; memoryGb: MemoryRange };
    mongoVersion: string | null;
    qdrantVersion: string | null;
  };
  config: {
    providers: Record<string, number> | null;
    models: { catalog: string[]; custom: number } | null;
    email: boolean | null;
    signIn: { google: boolean; github: boolean; microsoft: boolean } | null;
    autologin: boolean;
    voice: boolean | null;
  };
  size: {
    users: SizeRange | null;
    workspaces: SizeRange | null;
    agents: SizeRange | null;
    appsInstalled: SizeRange | null;
    automations: SizeRange | null;
    tasks: SizeRange | null;
    conversations: SizeRange | null;
  };
  activity: {
    activeUsers: number | null;
    activeAgents: number | null;
    conversations: number | null;
    userMessages: number | null;
    agentTurns: number | null;
    automateRuns: number | null;
    tasksCompleted: number | null;
    voiceSessions: number | null;
    apps: Record<string, AppCalls> | null;
  };
  health: {
    turnErrors: Record<string, number> | null;
    backendStarts: number;
  };
}

export interface ReportInputs {
  db: Db;
  now: Date;
  installId: string;
  installedAt: Date | null;
  processStartedAt: Date;
  /** Backend starts recorded for this install. */
  starts: Date[];
  version: string | null;
  imageTag: string | null;
  platform: string;
  arch: string;
  cpuCount: number;
  memoryBytes: number;
  /** Provider types the code lists; any other type is counted as custom. */
  knownProviderTypes: ReadonlySet<string>;
  /** Model ids defined in the code; any other id is counted as custom. */
  catalogModelIds: ReadonlySet<string>;
  email: () => boolean;
  voice: () => boolean;
  signIn: () => { google: boolean; github: boolean; microsoft: boolean };
  autologin: boolean;
  qdrantVersion: () => Promise<string | null>;
}

async function safe<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch {
    return null;
  }
}

function safeSync<T>(run: () => T): T | null {
  try {
    return run();
  } catch {
    return null;
  }
}

const limit = { maxTimeMS: QUERY_LIMIT_MS };

const coll = (db: Db, name: CollectionName) => collection<Document>(db, name);

async function ranged(count: Promise<number>): Promise<SizeRange | null> {
  const n = await safe(() => count);
  return n === null ? null : sizeRange(n);
}

async function buildSize(db: Db): Promise<TelemetryReport['size']> {
  const estimated = (name: CollectionName) => ranged(coll(db, name).estimatedDocumentCount(limit));
  const [users, workspaces, agents, appsInstalled, automations, tasks, conversations] = await Promise.all([
    ranged(coll(db, COLLECTIONS.users).countDocuments(notDeleted(), limit)),
    estimated(COLLECTIONS.workspaces),
    estimated(COLLECTIONS.agents),
    estimated(COLLECTIONS.apps),
    estimated(COLLECTIONS.automateStarters),
    ranged(coll(db, COLLECTIONS.todoNodes).countDocuments({ kind: 'task' }, limit)),
    estimated(COLLECTIONS.channels),
  ]);
  return { users, workspaces, agents, appsInstalled, automations, tasks, conversations };
}

async function buildProviders(db: Db, known: ReadonlySet<string>): Promise<Record<string, number> | null> {
  return safe(async () => {
    const rows = await coll(db, COLLECTIONS.userProviders)
      .aggregate<{ _id: unknown; n: number }>(
        [{ $match: { status: { $ne: 'disabled' } } }, { $group: { _id: '$providerType', n: { $sum: 1 } } }],
        limit,
      )
      .toArray();
    const out: Record<string, number> = { custom: 0 };
    for (const row of rows) {
      const type = typeof row._id === 'string' && known.has(row._id) ? row._id : 'custom';
      out[type] = (out[type] ?? 0) + row.n;
    }
    return out;
  });
}

async function buildModels(db: Db, catalog: ReadonlySet<string>): Promise<{ catalog: string[]; custom: number } | null> {
  return safe(async () => {
    const pinned = await coll(db, COLLECTIONS.agents)
      .distinct('selectedModelId', { selectedModelId: { $type: 'string' } }, limit);
    const defaults = await coll(db, COLLECTIONS.userProviders)
      .distinct('defaultModelId', { defaultModelId: { $type: 'string' }, status: { $ne: 'disabled' } }, limit);
    const ids = new Set<string>([...pinned, ...defaults].filter((id): id is string => typeof id === 'string' && id !== ''));
    const named = [...ids].filter((id) => catalog.has(id)).sort();
    return { catalog: named.slice(0, MAX_NAMES), custom: ids.size - named.length };
  });
}

/** Ids of the catalogue apps published by Teros: the only app names a report may carry. */
async function terosAppIds(db: Db): Promise<Set<string>> {
  const rows = await coll(db, COLLECTIONS.mcaCatalog)
    .find({ 'author.email': /@teros\.ai$/i }, { projection: { _id: 0, mcaId: 1 }, ...limit })
    .toArray();
  return new Set(rows.map((r) => r.mcaId).filter((id): id is string => typeof id === 'string'));
}

interface Facets {
  userMessages: Array<{ n: number }>;
  users: Array<{ n: number }>;
  agents: Array<{ n: number }>;
  turns: Array<{ n: number }>;
  conversations: Array<{ n: number }>;
  apps: Array<{ _id: { mcaId: unknown; failed: boolean }; n: number }>;
  errors: Array<{ _id: unknown; n: number }>;
}

const first = (rows: Array<{ n: number }>): number => rows[0]?.n ?? 0;

type MessageActivity = Pick<
  TelemetryReport['activity'],
  'activeUsers' | 'activeAgents' | 'conversations' | 'userMessages' | 'agentTurns' | 'apps'
> & { turnErrors: Record<string, number> | null };

const NO_MESSAGE_ACTIVITY: MessageActivity = {
  activeUsers: null,
  activeAgents: null,
  conversations: null,
  userMessages: null,
  agentTurns: null,
  apps: null,
  turnErrors: null,
};

async function buildMessageActivity(db: Db, start: Date, end: Date): Promise<MessageActivity> {
  const result = await safe(async (): Promise<MessageActivity> => {
    const startIso = start.toISOString();
    const active = await coll(db, COLLECTIONS.channels)
      .find({ lastMessageAt: { $gte: startIso } }, { projection: { _id: 0, channelId: 1 }, ...limit })
      .limit(MAX_ACTIVE_CONVERSATIONS)
      .toArray();
    const channelIds = active.map((c) => c.channelId).filter((id): id is string => typeof id === 'string');
    if (channelIds.length === 0) {
      return { activeUsers: 0, activeAgents: 0, conversations: 0, userMessages: 0, agentTurns: 0, apps: {}, turnErrors: {} };
    }

    const distinct = (match: Document, field: string): Document[] => [
      { $match: { ...match, [field]: { $type: 'string' } } },
      { $group: { _id: `$${field}` } },
      { $count: 'n' },
    ];
    const pipeline: Document[] = [
      { $match: { channelId: { $in: channelIds }, timestamp: { $gte: startIso, $lt: end.toISOString() } } },
      // Only the fields counted below leave this stage: no text, input or output.
      {
        $project: {
          _id: 0,
          channelId: 1,
          role: 1,
          agentId: 1,
          turnId: 1,
          senderId: { $ifNull: ['$userId', '$sender.id'] },
          type: '$content.type',
          mcaId: '$content.mcaId',
          failed: { $eq: ['$content.status', 'failed'] },
          errorType: '$content.errorType',
        },
      },
      {
        $facet: {
          userMessages: [{ $match: { role: 'user' } }, { $count: 'n' }],
          users: distinct({ role: 'user' }, 'senderId'),
          agents: distinct({ role: 'assistant' }, 'agentId'),
          turns: distinct({ role: 'assistant' }, 'turnId'),
          conversations: [{ $match: { role: { $in: ['user', 'assistant'] } } }, { $group: { _id: '$channelId' } }, { $count: 'n' }],
          apps: [
            { $match: { type: 'tool_execution' } },
            { $group: { _id: { mcaId: '$mcaId', failed: '$failed' }, n: { $sum: 1 } } },
          ],
          errors: [{ $match: { type: 'error' } }, { $group: { _id: '$errorType', n: { $sum: 1 } } }],
        },
      },
    ];
    const [facets] = await coll(db, COLLECTIONS.channelMessages).aggregate<Facets>(pipeline, limit).toArray();
    if (!facets) return NO_MESSAGE_ACTIVITY;

    const named = await terosAppIds(db);
    const apps: Record<string, AppCalls> = {};
    for (const row of facets.apps) {
      const id = typeof row._id.mcaId === 'string' && named.has(row._id.mcaId) ? row._id.mcaId : 'custom';
      const entry = (apps[id] ??= { calls: 0, errors: 0 });
      entry.calls += row.n;
      if (row._id.failed) entry.errors += row.n;
    }

    const turnErrors: Record<string, number> = {};
    for (const row of facets.errors) {
      const code = typeof row._id === 'string' && CODE.test(row._id) ? row._id.toLowerCase() : 'other';
      turnErrors[code] = (turnErrors[code] ?? 0) + row.n;
    }

    return {
      activeUsers: first(facets.users),
      activeAgents: first(facets.agents),
      conversations: first(facets.conversations),
      userMessages: first(facets.userMessages),
      agentTurns: first(facets.turns),
      apps,
      turnErrors,
    };
  });
  return result ?? NO_MESSAGE_ACTIVITY;
}

async function mongoVersion(db: Db): Promise<string | null> {
  return safe(async () => majorMinor((await db.command({ buildInfo: 1, maxTimeMS: QUERY_LIMIT_MS })).version));
}

export async function buildTelemetryReport(input: ReportInputs): Promise<TelemetryReport> {
  const { db, now } = input;
  const start = new Date(now.getTime() - WINDOW_MS);

  const [size, providers, models, messages, automateRuns, tasksCompleted, voiceSessions, mongo, qdrant] =
    await Promise.all([
      buildSize(db),
      buildProviders(db, input.knownProviderTypes),
      buildModels(db, input.catalogModelIds),
      buildMessageActivity(db, start, now),
      safe(() =>
        coll(db, COLLECTIONS.automateExecutions).countDocuments({ createdAt: { $gte: start.toISOString() } }, limit),
      ),
      safe(() =>
        coll(db, COLLECTIONS.todoNodes)
          .countDocuments({ kind: 'task', state: 'done', updatedAt: { $gte: start.getTime() } }, limit),
      ),
      safe(() => coll(db, COLLECTIONS.voiceSessions).countDocuments({ startedAt: { $gte: start } }, limit)),
      mongoVersion(db),
      safe(() => input.qdrantVersion()),
    ]);

  const { turnErrors, ...messageActivity } = messages;

  return {
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    installId: input.installId,
    sentAt: now.toISOString(),
    window: { start: start.toISOString(), end: now.toISOString() },
    install: {
      version: input.version,
      edition: 'community',
      imageTag: input.imageTag && CODE.test(input.imageTag) ? input.imageTag : null,
      installedOn: input.installedAt ? input.installedAt.toISOString().slice(0, 10) : null,
      uptimeHours: Math.max(0, Math.floor((now.getTime() - input.processStartedAt.getTime()) / 3_600_000)),
      os: input.platform,
      arch: input.arch,
      hardware: { cpus: cpuRange(input.cpuCount), memoryGb: memoryRange(input.memoryBytes) },
      mongoVersion: mongo,
      qdrantVersion: majorMinor(qdrant),
    },
    config: {
      providers,
      models,
      email: safeSync(input.email),
      signIn: safeSync(() => {
        const methods = input.signIn();
        return { google: !!methods.google, github: !!methods.github, microsoft: !!methods.microsoft };
      }),
      autologin: input.autologin,
      voice: safeSync(input.voice),
    },
    size,
    activity: { ...messageActivity, automateRuns, tasksCompleted, voiceSessions },
    health: {
      turnErrors,
      backendStarts: input.starts.filter((at) => at.getTime() >= start.getTime()).length,
    },
  };
}
