/**
 * MongoDB Session Store
 *
 * Stores conversation sessions, messages, and compactions in MongoDB.
 *
 * Collections:
 * - sessions: Session metadata (no embedded messages)
 * - messages: Individual messages with parts
 * - compactions: Conversation summaries when context limit reached
 *
 * To load conversation for LLM:
 * 1. Check for latest compaction
 * 2. If exists, use summary + messages after lastMessageId
 * 3. If not, use all messages
 */

import type { Message, MessagesForLLM, MessageWithParts, Part, Session } from '@teros/core';
import { SessionStore, filterRedactedForViewer } from '@teros/core';
import type { Collection, Db, ObjectId } from 'mongodb';
import type { Compaction, StoredMessage } from '../types/database';

export class MongoSessionStore extends SessionStore {
  private sessions: Collection<Session>;
  private messages: Collection<StoredMessage>;
  private compactions: Collection<Compaction>;

  constructor(private db: Db) {
    super();
    this.sessions = db.collection<Session>('sessions');
    this.messages = db.collection<StoredMessage>('session_messages');
    this.compactions = db.collection<Compaction>('compactions');
    // Indexes (session_messages, compactions, sessions) live in src/db/indexes.ts (GOV-4).
  }

  // ============================================================================
  // SESSION OPERATIONS
  // ============================================================================

  async getSession(sessionId: string): Promise<Session | undefined> {
    const session = await this.sessions.findOne({ id: sessionId } as any);
    return session || undefined;
  }

  async writeSession(session: Session): Promise<void> {
    // Remove legacy embedded messages if present
    const { messages: _removed, ...sessionWithoutMessages } = session as any;

    await this.sessions.updateOne(
      { id: session.id } as any,
      { $set: sessionWithoutMessages },
      { upsert: true },
    );
  }

  async deleteSession(sessionId: string): Promise<void> {
    // Delete session, messages, and compactions
    await Promise.all([
      this.sessions.deleteOne({ id: sessionId } as any),
      this.messages.deleteMany({ sessionId }),
      this.compactions.deleteMany({ sessionId }),
    ]);
  }

  async listSessions(userId: string): Promise<Session[]> {
    return (await this.sessions
      .find({ userId } as any)
      .sort({ 'time.updated': -1 })
      .toArray()) as Session[];
  }

  async touchSession(sessionId: string): Promise<void> {
    await this.sessions.updateOne({ id: sessionId } as any, {
      $set: { 'time.updated': Date.now() },
    });
  }

  // ============================================================================
  // MESSAGE OPERATIONS
  // ============================================================================

  async writeMessage(message: Message): Promise<void> {
    // Idempotent by info.id (2026-10-28): MessageProcessor writes an assistant
    // message TWICE (next() opens it, finish() persists the completed info) and
    // the blind insertOne left a second, always-empty doc behind on every turn —
    // 300k+ junk docs (47% of session_messages) on RAW at diagnosis time, and
    // every history load returns both copies. Upsert on info.id: the finish()
    // write updates the info in place; parts are never touched here (they
    // stream in via writePart). Pre-existing duplicates are left as-is —
    // dedupe + unique index is follow-up work.
    await this.messages.updateOne(
      { 'info.id': message.id },
      {
        $set: { sessionId: message.sessionID, info: message },
        $setOnInsert: { parts: [] as Part[] },
      },
      { upsert: true },
    );

    // Touch session
    await this.sessions.updateOne({ id: message.sessionID } as any, {
      $set: { 'time.updated': Date.now() },
    });
  }

  async updateUserMessageQueueState(
    messageId: string,
    state: 'pending' | 'running' | 'done',
  ): Promise<void> {
    await this.messages.updateOne(
      { 'info.id': messageId, 'info.role': 'user' },
      { $set: { 'info.meta.queueState': state } },
    );
  }

  async listPendingQueueMessages(channelIds: string[]): Promise<MessageWithParts[]> {
    if (channelIds.length === 0) return [];
    const cursor = this.messages.find({
      'info.role': 'user',
      'info.sessionID': { $in: channelIds },
      'info.meta.queueState': { $in: ['pending', 'running'] },
    });
    const stored = await cursor.toArray();
    return stored
      .sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0))
      .map((s) => ({ info: s.info, parts: s.parts ?? [] }));
  }

  async writePart(part: Part): Promise<void> {
    const messageId = part.messageID;
    const partId = part.id;

    // First, try to update existing part (for streaming updates)
    const updateResult = await this.messages.updateOne(
      {
        'info.id': messageId,
        'parts.id': partId,
      },
      {
        $set: { 'parts.$': part },
      },
    );

    // If no part was updated, it's a new part - push it
    if (updateResult.matchedCount === 0) {
      await this.messages.updateOne({ 'info.id': messageId }, { $push: { parts: part } });
    }

    // Touch session
    await this.sessions.updateOne({ id: part.sessionID } as any, {
      $set: { 'time.updated': Date.now() },
    });
  }

  /**
   * Get all messages for a session (without compaction filtering)
   * Used internally and for migration
   */
  async getAllMessages(sessionId: string): Promise<MessageWithParts[]> {
    const messages = await this.messages.find({ sessionId }).sort({ _id: 1 }).toArray();

    return messages
      .filter((msg) => msg.info && msg.info.role)
      .map((msg) => ({
        info: msg.info,
        parts: msg.parts || [],
      }));
  }

  /**
   * Get messages with compaction awareness
   * This is the main method for loading conversation for LLM
   *
   * MUW-F1: when `viewerId` is provided, redacted messages are filtered
   * for non-owners (viewerId !== session.userId). Internal callers
   * (compaction, reconciliation, interruption notes) omit `viewerId`
   * and receive the full, unfiltered context.
   */
  async getMessagesForLLM(
    sessionId: string,
    viewerId?: string,
    opts?: { viewerKind?: 'human' | 'agent' },
  ): Promise<MessagesForLLM> {
    // 1. Check for latest compaction
    const lastCompaction = await this.compactions.findOne({ sessionId }, { sort: { _id: -1 } });

    // 2. Build query based on compaction
    const query: any = { sessionId };
    if (lastCompaction) {
      query._id = { $gt: lastCompaction.lastMessageId };
    }

    // 3. Get messages
    const messages = await this.messages.find(query).sort({ _id: 1 }).toArray();

    const messageWithParts = messages
      .filter((msg) => msg.info && msg.info.role)
      .map((msg) => ({
        info: msg.info,
        parts: msg.parts || [],
      }));

    // MUW-F1: filter redacted content for non-owners
    let ownerId: string | undefined;
    if (viewerId) {
      const session = await this.sessions.findOne({ id: sessionId } as any);
      ownerId = (session as any)?.userId;
    }

    return {
      summary: lastCompaction?.summary,
      messages: filterRedactedForViewer(messageWithParts, ownerId, viewerId, opts),
    };
  }

  /**
   * Get messages with parts - implements SessionStore interface
   * Now uses compaction-aware loading
   */
  async getMessagesWithParts(sessionId: string): Promise<MessageWithParts[]> {
    // For backward compatibility, return all messages after compaction boundary
    const { messages } = await this.getMessagesForLLM(sessionId);
    return messages;
  }

  async listParts(messageId: string): Promise<Part[]> {
    const message = await this.messages.findOne({ 'info.id': messageId });
    return message?.parts || [];
  }

  // ============================================================================
  // COMPACTION OPERATIONS
  // ============================================================================

  /**
   * Get the latest compaction summary for a session
   */
  async getCompactionSummary(sessionId: string): Promise<string | undefined> {
    const lastCompaction = await this.compactions.findOne({ sessionId }, { sort: { _id: -1 } });
    return lastCompaction?.summary;
  }

  /**
   * Create a new compaction record
   * This is append-only - old compactions are preserved
   */
  async createCompaction(
    sessionId: string,
    summary: string,
    lastMessageId: ObjectId,
    stats: {
      messagesCompacted: number;
      tokensBefore: number;
      tokensAfter: number;
    },
  ): Promise<void> {
    const compaction: Compaction = {
      sessionId,
      summary,
      lastMessageId,
      stats,
      createdAt: new Date(),
    };

    await this.compactions.insertOne(compaction);

    // Update session flag
    await this.sessions.updateOne({ id: sessionId } as any, {
      $set: { hasCompaction: true, 'time.updated': Date.now() },
    });

    console.log(`[MongoSessionStore] Created compaction for session ${sessionId}:`, {
      messagesCompacted: stats.messagesCompacted,
      tokensBefore: stats.tokensBefore,
      tokensAfter: stats.tokensAfter,
    });
  }

  /**
   * Get the MongoDB ObjectId of the last message in a session
   * Used when creating compaction to mark the boundary
   */
  async getLastMessageObjectId(sessionId: string): Promise<ObjectId | undefined> {
    const lastMessage = await this.messages.findOne(
      { sessionId },
      { sort: { _id: -1 }, projection: { _id: 1 } },
    );
    return lastMessage?._id;
  }

  /**
   * Resolve the compaction boundary: the ObjectId of the LAST message that was
   * folded into the summary. `compactedMessageIds` are `info.id` strings.
   *
   * CTX-002: the boundary MUST be the last *compacted* message, not the
   * session's last message. `getMessagesForLLM` returns messages with
   * `_id > boundary`; if the boundary were the session's last message, the
   * recent messages that compaction deliberately protected (and did NOT
   * summarize) would be excluded from the reload AND absent from the summary,
   * i.e. silently lost on the next turn. Verified against real data: a single
   * compaction dropped 51 protected messages.
   */
  private async resolveCompactionBoundary(
    sessionId: string,
    compactedMessageIds: string[],
  ): Promise<ObjectId | undefined> {
    if (compactedMessageIds.length === 0) return undefined;
    const lastCompactedInfoId = compactedMessageIds[compactedMessageIds.length - 1];
    const boundaryDoc = await this.messages.findOne(
      { sessionId, 'info.id': lastCompactedInfoId } as any,
      { projection: { _id: 1 } },
    );
    return boundaryDoc?._id;
  }

  /**
   * Override base class method - no longer stores in session
   */
  async updateCompactionSummary(
    sessionId: string,
    summary: string,
    compactedMessageIds: string[],
    stats?: {
      messagesCompacted: number;
      tokensBefore: number;
      tokensAfter: number;
    },
  ): Promise<void> {
    // Boundary = last COMPACTED message (CTX-002), NOT the session's last one.
    const boundaryId = await this.resolveCompactionBoundary(sessionId, compactedMessageIds);
    if (!boundaryId) {
      console.warn(
        `[MongoSessionStore] Cannot resolve compaction boundary for session ${sessionId} ` +
          `(compactedMessageIds=${compactedMessageIds.length}) — skipping compaction to avoid message loss`,
      );
      return;
    }

    // Create compaction record with real token stats from the CompactionResult
    await this.createCompaction(sessionId, summary, boundaryId, {
      messagesCompacted: stats?.messagesCompacted ?? compactedMessageIds.length,
      tokensBefore: stats?.tokensBefore ?? 0,
      tokensAfter: stats?.tokensAfter ?? 0,
    });
  }

  // ============================================================================
  // MIGRATION HELPERS
  // ============================================================================

  /**
   * Migrate a session from embedded messages to separate collection
   * Returns true if migration was performed
   */
  async migrateSession(sessionId: string): Promise<boolean> {
    const session = (await this.sessions.findOne({ id: sessionId } as any)) as any;
    if (!session) return false;

    const embeddedMessages = session.messages || [];
    if (embeddedMessages.length === 0) return false;

    // Data-loss guard (TER-462): the migration is IRREVERSIBLE
    // ($unset deletes the embedded ones). If any message fails the minimal shape,
    // abort this session WITHOUT touching anything — before, malformed ones were
    // silently dropped and the $unset lost them forever.
    const validMessages = embeddedMessages.filter(
      (msg: any) => msg && msg.info && msg.info.role,
    );
    if (validMessages.length !== embeddedMessages.length) {
      console.warn(
        `[MongoSessionStore] Session ${sessionId} has ${
          embeddedMessages.length - validMessages.length
        } malformed embedded message(s) — skipping migration to avoid data loss. Inspect manually.`,
      );
      return false;
    }

    // Check if already migrated (messages exist in collection)
    const existingCount = await this.messages.countDocuments({ sessionId });
    if (existingCount > 0) {
      // Resume after a crash between insertMany and $unset (TER-462): if the
      // collection already has EXACTLY this session's messages, the
      // previous pass died halfway — complete the cleanup. With different
      // counts there is a real conflict: do not touch anything.
      if (existingCount === validMessages.length) {
        // The previous pass inserted the messages but died before the $unset.
        // It may have died BEFORE or AFTER migrating the compaction — complete it only
        // if it is embedded and has NOT landed in its collection yet. Without this, the
        // $unset deleted the embedded compaction without recreating it → irreversible
        // loss (the same class of bug as F1, shifted to the
        // compaction field). createCompaction is append-only, so recreating it without the
        // existence guard would duplicate it.
        if (session.compaction?.summary) {
          const existingCompaction = await this.compactions.findOne({ sessionId });
          if (!existingCompaction) {
            // CTX-002: boundary = last compacted message, not the session's
            // last. Fall back to the session's last message only for legacy
            // records with no compactedMessageIds (can't do better for old data).
            const compactedIds: string[] = session.compaction.compactedMessageIds ?? [];
            const boundaryId =
              (await this.resolveCompactionBoundary(sessionId, compactedIds)) ??
              (await this.getLastMessageObjectId(sessionId));
            if (boundaryId) {
              await this.createCompaction(sessionId, session.compaction.summary, boundaryId, {
                messagesCompacted: compactedIds.length,
                tokensBefore: 0,
                tokensAfter: 0,
              });
            }
          }
        }
        await this.sessions.updateOne({ id: sessionId } as any, {
          $unset: { messages: '', compaction: '' },
        });
        console.log(
          `[MongoSessionStore] Session ${sessionId} was half-migrated (collection complete) — finished cleanup of embedded messages`,
        );
        return true;
      }
      console.warn(
        `[MongoSessionStore] Session ${sessionId} has ${existingCount} messages in collection but ${validMessages.length} embedded — count mismatch, skipping. Inspect manually.`,
      );
      return false;
    }

    // Insert messages into collection
    const storedMessages: StoredMessage[] = validMessages.map((msg: any) => ({
      sessionId,
      info: msg.info,
      parts: msg.parts || [],
    }));

    if (storedMessages.length > 0) {
      await this.messages.insertMany(storedMessages);
    }

    // Migrate compaction if exists
    if (session.compaction?.summary) {
      const lastMessageId = await this.getLastMessageObjectId(sessionId);
      if (lastMessageId) {
        await this.createCompaction(sessionId, session.compaction.summary, lastMessageId, {
          messagesCompacted: session.compaction.compactedMessageIds?.length || 0,
          tokensBefore: 0,
          tokensAfter: 0,
        });
      }
    }

    // Remove embedded messages from session
    await this.sessions.updateOne({ id: sessionId } as any, {
      $unset: { messages: '', compaction: '' },
    });

    console.log(
      `[MongoSessionStore] Migrated session ${sessionId}: ${storedMessages.length} messages`,
    );
    return true;
  }

  /**
   * Migrate all sessions with embedded messages
   */
  async migrateAllSessions(): Promise<{ migrated: number; skipped: number }> {
    const sessions = await this.sessions.find({ messages: { $exists: true } } as any).toArray();

    let migrated = 0;
    let skipped = 0;

    for (const session of sessions) {
      const wasMigrated = await this.migrateSession(session.id);
      if (wasMigrated) {
        migrated++;
      } else {
        skipped++;
      }
    }

    return { migrated, skipped };
  }
}
