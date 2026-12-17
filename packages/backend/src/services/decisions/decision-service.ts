/**
 * DecisionService — the register of decisions of a workspace: agents propose,
 * a person answers, Teros records who answered (docs/specs/core/decisions.md).
 *
 * An answer is first kept on the open decision with the time it takes effect
 * (30 seconds, or the next morning when it cannot be reversed). `settleDue`
 * resolves what reached its time and hands the answer to the task or the
 * conversation that asked. Nothing edits a resolved decision.
 */

import {
  DECISION_UNDO_MS,
  type DecisionAsk,
  DecisionAskSchema,
  type DecisionCard,
  type DecisionDecider,
  DecisionDeciderSchema,
  type DecisionOrigin,
  type DecisionPiece,
  DecisionPieceSchema,
  DecisionProposalSchema,
  type DecisionTopic,
  type DecisionValue,
  discardedOptions,
  readAnswer,
} from "@teros/shared"
import type { Db, Filter, UpdateFilter } from "mongodb"
import { canAccessWorkspace } from "../../auth/workspace-access"
import { COLLECTIONS, collection, newId, workspaceFilter } from "../../db"
import { buildAvatarUrl } from "../../lib/avatar-url"
import { waitingForAnswer } from "../task-waits"
import {
  type DecisionActor,
  DecisionError,
  type DecisionRecord,
  type DecisionTalkEntry,
  type DecisionTopicRecord,
  isTimeZone,
  nextMorning,
  textKey,
} from "./decision-record"

/** What the register needs from the rest of Teros. */
export interface DecisionServiceDeps {
  /** The task the conversation works on stops with the question as its reason. @spec DECI-REQ-4 */
  blockTask(decision: DecisionRecord): Promise<void>
  /** The answers reach the task or the conversation that asked. @spec DECI-REQ-4 */
  deliver(decisions: DecisionRecord[]): Promise<void>
  /**
   * What a person said through "Something else" reaches the agent. `turnEnded`
   * is called when the agent has finished, whether it answered or failed.
   * @spec DECI-REQ-13
   */
  tellAgent(decision: DecisionRecord, said: DecisionTalkEntry, turnEnded: () => void): Promise<void>
  canAccessChannel(channelId: string, userId: string): Promise<boolean>
  broadcast(workspaceId: string, event: Record<string, unknown>): void
  /** The event bus of automations and apps. @spec DECI-REQ-9 */
  emit(topic: "decision.proposed" | "decision.resolved", payload: Record<string, unknown>): void
  now(): Date
}

/** Where an agent or a person proposes from. */
export interface DecisionPlace {
  workspaceId: string
  channelId: string
  messageId: string | null
}

const LEASE_MS = 60_000

const missing = (issues: { path: PropertyKey[]; message: string }[]) =>
  issues.map((i) => `${i.path.map(String).join(".") || "proposal"}: ${i.message}`).join("; ")

const duplicateKey = (e: unknown) => (e as { code?: number })?.code === 11000

const missingTarget = (e: unknown) => {
  const err = e as { code?: unknown; status?: unknown }
  return err?.code === "NOT_FOUND" || err?.status === 404
}

const asTopic = (t: DecisionTopicRecord): DecisionTopic => ({
  workspaceId: t.workspaceId,
  topicId: t.topicId,
  name: t.name,
  decider: t.decider,
  peopleOnly: t.peopleOnly,
})

export class DecisionService {
  /**
   * Decisions whose agent is reading what the person said. Kept in memory on
   * purpose: an agent that fails, or a restart, must leave the question
   * answerable, never waiting for a turn that is gone. @spec DECI-REQ-15
   */
  private readonly reading = new Set<string>()

  constructor(
    private readonly db: Db,
    private readonly deps: DecisionServiceDeps,
  ) {}

  private get decisions() {
    return collection<DecisionRecord>(this.db, COLLECTIONS.decisions)
  }
  private get topicDocs() {
    return collection<DecisionTopicRecord>(this.db, COLLECTIONS.decisionTopics)
  }

  // -------------------------------------------------------------------------
  // Proposing
  // -------------------------------------------------------------------------

  /** @spec DECI-REQ-3 */
  async propose(place: DecisionPlace, by: DecisionActor, input: unknown): Promise<DecisionRecord> {
    const parsed = DecisionProposalSchema.safeParse(input)
    if (!parsed.success) throw new DecisionError("INVALID_PROPOSAL", missing(parsed.error.issues))
    const p = parsed.data
    const origin = await this.originOf(place)
    const topic = p.topic ? await this.topicNamed(place.workspaceId, p.topic) : null
    if (p.replaces) await this.inForceOrFail(place.workspaceId, p.replaces)

    const at = this.deps.now()
    const record: DecisionRecord = {
      workspaceId: place.workspaceId,
      decisionId: newId("dec"),
      status: "proposed",
      question: p.question,
      questionKey: textKey(p.question),
      context: p.context,
      ask: p.ask,
      askedBefore: [],
      piece: p.piece ?? null,
      documents: p.documents,
      irreversible: p.irreversible,
      topicId: topic?.topicId ?? null,
      proposedBy: by,
      origin,
      talk: [],
      answer: null,
      discarded: [],
      replaces: p.replaces ?? null,
      replacedBy: null,
      undelivered: false,
      leaseUntil: at,
      createdAt: at,
      updatedAt: at,
      resolvedAt: null,
    }
    try {
      await this.decisions.insertOne({ ...record })
    } catch (e) {
      if (!duplicateKey(e)) throw e
      const open = await this.decisions.findOne(
        workspaceFilter(place.workspaceId, { questionKey: record.questionKey, status: "proposed" }),
      )
      throw new DecisionError(
        "ALREADY_OPEN",
        `This question is already open as ${open?.decisionId}. Wait for its answer.`,
      )
    }
    await this.deps.blockTask(record)
    this.changed(record)
    this.deps.emit("decision.proposed", this.eventOf(record))
    return record
  }

  /** A person proposes from a conversation they can open. @spec DECI-REQ-3 */
  async proposeAsPerson(
    place: DecisionPlace,
    userId: string,
    input: unknown,
  ): Promise<DecisionRecord> {
    if (!(await this.deps.canAccessChannel(place.channelId, userId))) {
      throw new DecisionError("ACCESS_DENIED", "You cannot open this conversation")
    }
    return this.propose(place, { kind: "user", id: userId }, input)
  }

  /**
   * An agent takes a decision of its own topic.
   * @spec DECI-REQ-2, DECI-REQ-5
   */
  async take(
    place: DecisionPlace,
    agentId: string,
    input: {
      question: string
      decided: string
      why: string
      topic: string
      discarded: { label: string; reason: string }[]
      replaces?: string
    },
  ): Promise<DecisionRecord> {
    const topic = await this.topicNamed(place.workspaceId, input.topic)
    if (topic.peopleOnly || topic.decider?.kind !== "agent" || topic.decider.agentId !== agentId) {
      throw new DecisionError(
        "NOT_DECIDER",
        `You do not decide "${topic.name}". Propose it to a person instead.`,
      )
    }
    if (input.replaces) {
      const old = await this.inForceOrFail(place.workspaceId, input.replaces)
      if (old.answer?.by.kind === "user") {
        throw new DecisionError(
          "TAKEN_BY_PERSON",
          `${old.decisionId} was decided by a person. Propose the change to a person.`,
        )
      }
    }
    const at = this.deps.now()
    const by: DecisionActor = { kind: "agent", id: agentId }
    const record: DecisionRecord = {
      workspaceId: place.workspaceId,
      decisionId: newId("dec"),
      status: "approved",
      question: input.question,
      questionKey: textKey(input.question),
      context: input.why,
      ask: null,
      askedBefore: [],
      piece: null,
      documents: [],
      irreversible: false,
      topicId: topic.topicId,
      proposedBy: by,
      origin: await this.originOf(place),
      talk: [],
      answer: {
        value: null,
        decided: input.decided,
        result: input.decided,
        rejected: false,
        by,
        at,
        settlesAt: at,
      },
      discarded: input.discarded,
      replaces: input.replaces ?? null,
      replacedBy: null,
      undelivered: false,
      leaseUntil: at,
      createdAt: at,
      updatedAt: at,
      resolvedAt: at,
    }
    await this.decisions.insertOne({ ...record })
    await this.retire(record)
    this.changed(record)
    this.deps.emit("decision.resolved", this.eventOf(record))
    return record
  }

  // -------------------------------------------------------------------------
  // The person
  // -------------------------------------------------------------------------

  /**
   * A signed-in person answers. `timeZone` is the one of their device: an
   * answer that cannot be reversed waits for their next morning.
   * @spec DECI-REQ-2, DECI-REQ-14
   */
  async answer(
    workspaceId: string,
    decisionId: string,
    userId: string,
    input: { value: unknown; timeZone: unknown },
  ): Promise<DecisionRecord> {
    const record = await this.openFor(workspaceId, decisionId, userId)
    if (!isTimeZone(input.timeZone))
      throw new DecisionError("INVALID_ANSWER", "timeZone must be an IANA time zone")
    const reading = record.ask && readAnswer(record.ask, input.value)
    if (!reading)
      throw new DecisionError("INVALID_ANSWER", "This is not one of the answers of the question")
    const at = this.deps.now()
    const waits = record.irreversible && !reading.rejected
    return this.giveAnswer(record, {
      value: input.value as DecisionValue,
      ...reading,
      by: { kind: "user", id: userId },
      at,
      settlesAt: waits
        ? nextMorning(at, input.timeZone)
        : new Date(at.getTime() + DECISION_UNDO_MS),
    })
  }

  /** The first answer counts: the write is refused when there is one already. */
  private async giveAnswer(
    record: DecisionRecord,
    answer: NonNullable<DecisionRecord["answer"]>,
  ): Promise<DecisionRecord> {
    const updated = await this.writeOpen(
      record,
      { answer: null, ask: record.ask },
      { $set: { answer } },
    )
    if (!updated)
      throw new DecisionError(
        "ALREADY_ANSWERED",
        "Somebody has just answered, or the question changed",
      )
    this.changed(updated)
    return updated
  }

  /** @spec DECI-REQ-14 */
  async undo(workspaceId: string, decisionId: string, userId: string): Promise<DecisionRecord> {
    const record = await this.require(workspaceId, decisionId)
    await this.mayAnswerOrFail(record, userId)
    if (record.status !== "proposed")
      throw new DecisionError("RESOLVED", "It is already done and cannot be undone")
    if (!record.answer) throw new DecisionError("NOT_ANSWERED", "There is no answer to undo")
    const updated = await this.writeOpen(
      record,
      { "answer.settlesAt": { $gt: this.deps.now() } } as Filter<DecisionRecord>,
      { $set: { answer: null } },
    )
    if (!updated) throw new DecisionError("RESOLVED", "It is already done and cannot be undone")
    this.changed(updated)
    return updated
  }

  /** "Something else": the person's own words reach the agent that asked. @spec DECI-REQ-13 */
  async say(
    workspaceId: string,
    decisionId: string,
    userId: string,
    said: { text: string; audio?: DecisionTalkEntry["audio"]; files: DecisionTalkEntry["files"] },
  ): Promise<DecisionRecord> {
    const record = await this.openFor(workspaceId, decisionId, userId)
    if (!said.text.trim() && !said.files.length)
      throw new DecisionError("INVALID_ANSWER", "Say something, or attach a file")
    const entry: DecisionTalkEntry = {
      from: "person",
      id: userId,
      text: said.text.trim(),
      ...(said.audio ? { audio: said.audio } : {}),
      files: said.files,
      at: this.deps.now(),
    }
    const updated = await this.writeOpen(record, { answer: null }, { $push: { talk: entry } })
    if (!updated) throw new DecisionError("ALREADY_ANSWERED", "Somebody has just answered")
    this.reading.add(updated.decisionId)
    this.changed(updated)
    const turnEnded = () => {
      this.reading.delete(updated.decisionId)
      this.changed(updated)
    }
    try {
      await this.deps.tellAgent(updated, entry, turnEnded)
    } catch (e) {
      turnEnded()
      throw e
    }
    return updated
  }

  // -------------------------------------------------------------------------
  // The agent, after the person's own words
  // -------------------------------------------------------------------------

  /**
   * The agent ends "Something else" in one of three ways. It needs words a
   * person sent after the agent's last turn: without them there is nothing to read.
   * @spec DECI-REQ-2, DECI-REQ-13
   */
  async respond(
    workspaceId: string,
    decisionId: string,
    agentId: string,
    outcome:
      | { kind: "decided"; understood: string; result: string }
      | { kind: "ask-again"; ask: unknown; piece?: unknown }
      | { kind: "answer"; text: string },
  ): Promise<DecisionRecord> {
    const record = await this.require(workspaceId, decisionId)
    if (record.status !== "proposed")
      throw new DecisionError("RESOLVED", "This decision is already resolved")
    if (!(await this.isItsAgent(record, agentId))) {
      throw new DecisionError("ACCESS_DENIED", "Only the agent that asked reads the answer")
    }
    if (record.answer) throw new DecisionError("ALREADY_ANSWERED", "A person has already answered")
    const said = record.talk.at(-1)
    if (said?.from !== "person")
      throw new DecisionError("NOTHING_SAID", "No person has said anything you have not answered")

    if (outcome.kind === "decided") {
      if (record.irreversible) {
        throw new DecisionError(
          "MUST_ASK_AGAIN",
          "It cannot be reversed: ask again with a yes or no before doing it",
        )
      }
      const at = this.deps.now()
      return this.giveAnswer(record, {
        value: null,
        decided: outcome.understood,
        result: outcome.result,
        rejected: false,
        by: { kind: "user", id: said.id },
        at,
        settlesAt: new Date(at.getTime() + DECISION_UNDO_MS),
      })
    }

    const entry: DecisionTalkEntry = {
      from: "agent",
      id: agentId,
      text: outcome.kind === "answer" ? outcome.text : "",
      files: [],
      at: this.deps.now(),
    }
    const update: UpdateFilter<DecisionRecord> =
      outcome.kind === "answer" ? { $push: { talk: entry } } : this.askAgain(record, outcome, entry)
    const updated = await this.writeOpen(
      record,
      { answer: null, talk: { $size: record.talk.length } },
      update,
    )
    if (!updated)
      throw new DecisionError(
        "ALREADY_ANSWERED",
        "The person said something more, or answered. Read it again",
      )
    this.changed(updated)
    return updated
  }

  /** The card returns as a yes or no with the changed thing in sight. @spec DECI-REQ-13 */
  private askAgain(
    record: DecisionRecord,
    input: { ask: unknown; piece?: unknown },
    entry: DecisionTalkEntry,
  ): UpdateFilter<DecisionRecord> {
    const ask = DecisionAskSchema.safeParse(input.ask)
    if (!ask.success) throw new DecisionError("INVALID_PROPOSAL", missing(ask.error.issues))
    if (ask.data.kind !== "yes-no")
      throw new DecisionError("INVALID_PROPOSAL", "ask: asking again is always a yes or no")
    const piece = input.piece === undefined ? null : DecisionPieceSchema.safeParse(input.piece)
    if (piece && !piece.success)
      throw new DecisionError("INVALID_PROPOSAL", missing(piece.error.issues))
    const next: { ask: DecisionAsk; piece: DecisionPiece | null } = {
      ask: ask.data,
      piece: piece?.data ?? null,
    }
    return {
      $set: next,
      $push: { talk: entry, askedBefore: { ask: record.ask as DecisionAsk, piece: record.piece } },
    }
  }

  // -------------------------------------------------------------------------
  // Time
  // -------------------------------------------------------------------------

  /** Resolve the answers whose time came and deliver them. @spec DECI-REQ-4, DECI-REQ-14 */
  async settleDue(): Promise<void> {
    const now = this.deps.now()
    const due = await this.decisions
      .find({ status: "proposed", "answer.settlesAt": { $lte: now } })
      .toArray()
    for (const record of due) await this.settle(record, now)
    const pending = await this.decisions
      .find({ undelivered: true, leaseUntil: { $lte: now } })
      .sort({ resolvedAt: 1 })
      .toArray()
    for (const record of pending) {
      try {
        await this.deliver(record, now)
      } catch (e) {
        console.error(`[decisions] could not deliver ${record.decisionId}:`, e)
      }
    }
  }

  private async settle(record: DecisionRecord, now: Date): Promise<void> {
    const answer = record.answer as NonNullable<DecisionRecord["answer"]>
    const settled = await this.writeOpen(
      record,
      { "answer.at": answer.at } as Filter<DecisionRecord>,
      {
        $set: {
          status: answer.rejected ? "rejected" : "approved",
          discarded:
            answer.value === null ? [] : discardedOptions(record.ask as DecisionAsk, answer.value),
          undelivered: true,
          resolvedAt: now,
        },
      },
    )
    if (!settled) return
    if (settled.status === "approved") await this.retire(settled)
    this.changed(settled)
    this.deps.emit("decision.resolved", this.eventOf(settled))
  }

  /**
   * A task with several open questions goes on when the last is answered, with
   * every answer at once.
   */
  private async deliver(record: DecisionRecord, now: Date): Promise<void> {
    const { workspaceId, origin } = record
    const ofTask = workspaceFilter<DecisionRecord>(workspaceId, {
      "origin.channelId": origin.channelId,
      "origin.nodeId": origin.nodeId,
    } as Filter<DecisionRecord>)
    // A task that also waits for an app goes on when it has both (PREQ-REQ-3).
    if (origin.nodeId && (await waitingForAnswer(this.db, workspaceId, [origin.nodeId])).size) return
    const group = origin.nodeId
      ? ofTask
      : workspaceFilter<DecisionRecord>(workspaceId, { decisionId: record.decisionId })
    const claimed: DecisionRecord[] = []
    for (const one of await this.decisions
      .find({ ...group, undelivered: true })
      .sort({ resolvedAt: 1 })
      .toArray()) {
      const { modifiedCount } = await this.decisions.updateOne(
        workspaceFilter(workspaceId, {
          decisionId: one.decisionId,
          undelivered: true,
          leaseUntil: { $lte: now },
        }),
        { $set: { leaseUntil: new Date(now.getTime() + LEASE_MS) } },
      )
      if (modifiedCount) claimed.push(one)
    }
    if (!claimed.length) return
    try {
      await this.deps.deliver(claimed)
    } catch (e) {
      if (!missingTarget(e)) throw e
      await this.decisions.updateMany(
        workspaceFilter(workspaceId, { decisionId: { $in: claimed.map((c) => c.decisionId) } }),
        { $set: { undelivered: false } },
      )
      return
    }
    await this.decisions.updateMany(
      workspaceFilter(workspaceId, { decisionId: { $in: claimed.map((c) => c.decisionId) } }),
      {
        $set: { undelivered: false },
      },
    )
  }

  /** The decision a new one replaces stops being in force. @spec DECI-REQ-1 */
  private async retire(record: DecisionRecord): Promise<void> {
    if (!record.replaces) return
    const old = await this.decisions.findOneAndUpdate(
      workspaceFilter(record.workspaceId, { decisionId: record.replaces, status: "approved" }),
      { $set: { status: "replaced", replacedBy: record.decisionId, updatedAt: this.deps.now() } },
      { returnDocument: "after" },
    )
    if (old) this.changed(old)
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  /** @spec DECI-REQ-10 */
  async get(workspaceId: string, decisionId: string): Promise<DecisionRecord> {
    return this.require(workspaceId, decisionId)
  }

  /** Newest first; what waits, oldest first. @spec DECI-REQ-7, DECI-REQ-9 */
  async list(
    workspaceId: string,
    filter: {
      status?: DecisionRecord["status"][]
      topic?: string
      text?: string
      nodeId?: string
      limit: number
    },
  ): Promise<DecisionRecord[]> {
    const query: Filter<DecisionRecord> = {}
    if (filter.status) query.status = { $in: filter.status }
    if (filter.nodeId) Object.assign(query, { "origin.nodeId": filter.nodeId })
    if (filter.topic) query.topicId = (await this.topicNamed(workspaceId, filter.topic)).topicId
    if (filter.text) {
      const text = { $regex: filter.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" }
      query.$or = [
        { question: text },
        { context: text },
        { "answer.decided": text },
      ] as Filter<DecisionRecord>[]
    }
    const waiting = filter.status?.length === 1 && filter.status[0] === "proposed"
    return this.decisions
      .find(workspaceFilter(workspaceId, query), { projection: { _id: 0 } })
      .sort({ createdAt: waiting ? 1 : -1 })
      .limit(filter.limit)
      .toArray()
  }

  /** The open questions this person can answer now. @spec DECI-REQ-8, WAIT-REQ-1 */
  async waitingFor(workspaceId: string, userId: string): Promise<DecisionRecord[]> {
    const open = await this.decisions
      .find(workspaceFilter(workspaceId, { status: "proposed", answer: null }))
      .toArray()
    const mine = await Promise.all(open.map((record) => this.waitsFor(record, userId)))
    return open.filter((_, i) => mine[i])
  }

  private async waitsFor(record: DecisionRecord, userId: string): Promise<boolean> {
    const reading = record.talk.at(-1)?.from === "person"
    return !reading && (await this.mayAnswer(record, userId))
  }

  /** Of these conversations, those with a question this person can answer now. @spec DECI-REQ-8 */
  async waitingIn(
    channels: { channelId: string; workspaceId: string }[],
    userId: string,
  ): Promise<Set<string>> {
    const open = await this.decisions
      .find({
        workspaceId: { $in: [...new Set(channels.map((c) => c.workspaceId))] },
        status: "proposed",
        answer: null,
        "origin.channelId": { $in: channels.map((c) => c.channelId) },
      })
      .toArray()
    const waiting = new Set<string>()
    for (const record of open) {
      if (!waiting.has(record.origin.channelId) && (await this.waitsFor(record, userId))) {
        waiting.add(record.origin.channelId)
      }
    }
    return waiting
  }

  /** @spec DECI-REQ-6 */
  async inForce(
    workspaceId: string,
    limit: number,
  ): Promise<{ decisions: DecisionRecord[]; total: number }> {
    const query = workspaceFilter<DecisionRecord>(workspaceId, { status: "approved" })
    const [decisions, total] = await Promise.all([
      this.decisions
        .find(query, { projection: { _id: 0 } })
        .sort({ resolvedAt: -1 })
        .limit(limit)
        .toArray(),
      this.decisions.countDocuments(query),
    ])
    return { decisions, total }
  }

  /** @spec DECI-REQ-10, DECI-REQ-12 */
  async card(record: DecisionRecord, userId: string): Promise<DecisionCard> {
    const { workspaceId, origin } = record
    const [workspace, topic, proposer, canAnswer, canOpen] = await Promise.all([
      collection(this.db, COLLECTIONS.workspaces).findOne(
        { workspaceId },
        { projection: { name: 1 } },
      ),
      record.topicId
        ? this.topicDocs.findOne(workspaceFilter(workspaceId, { topicId: record.topicId }))
        : null,
      this.profileOf(record.proposedBy),
      this.mayAnswer(record, userId),
      this.deps.canAccessChannel(origin.channelId, userId),
    ])
    const { answer } = record
    return {
      decisionId: record.decisionId,
      workspaceId,
      workspaceName: String(workspace?.name ?? ""),
      status: record.status,
      question: record.question,
      context: record.context,
      ask: record.ask,
      piece: record.piece,
      documents: record.documents,
      irreversible: record.irreversible,
      topic: topic ? { topicId: topic.topicId, name: topic.name } : null,
      proposer: { ...record.proposedBy, ...proposer },
      origin: canOpen ? origin : null,
      talk: await Promise.all(
        record.talk.map(async (t) => ({
          ...t,
          name: (await this.profileOf({ kind: t.from === "agent" ? "agent" : "user", id: t.id }))
            .name,
          at: t.at.getTime(),
        })),
      ),
      agentReading:
        this.reading.has(record.decisionId) &&
        record.status === "proposed" &&
        !answer &&
        record.talk.at(-1)?.from === "person",
      answer: answer
        ? {
            value: answer.value,
            decided: answer.decided,
            result: answer.result,
            by: { ...answer.by, name: (await this.profileOf(answer.by)).name },
            at: answer.at.getTime(),
            settlesAt: answer.settlesAt.getTime(),
          }
        : null,
      discarded: record.discarded,
      replaces: record.replaces,
      replacedBy: record.replacedBy,
      canAnswer,
      createdAt: record.createdAt.getTime(),
      resolvedAt: record.resolvedAt?.getTime() ?? null,
    }
  }

  // -------------------------------------------------------------------------
  // Topics
  // -------------------------------------------------------------------------

  /** @spec DECI-REQ-5 */
  async topics(workspaceId: string): Promise<DecisionTopic[]> {
    const docs = await this.topicDocs
      .find(workspaceFilter(workspaceId))
      .sort({ nameKey: 1 })
      .toArray()
    return docs.map(asTopic)
  }

  /** Only the owner and admins. @spec DECI-REQ-5 */
  async saveTopic(
    workspaceId: string,
    userId: string,
    input: { topicId?: string; name: string; decider: DecisionDecider | null; peopleOnly: boolean },
  ): Promise<DecisionTopic> {
    await this.adminOrFail(workspaceId, userId)
    const name = input.name.trim()
    if (!name) throw new DecisionError("INVALID_TOPIC", "A topic needs a name")
    const decider = input.decider === null ? null : DecisionDeciderSchema.parse(input.decider)
    if (input.peopleOnly && decider?.kind === "agent") {
      throw new DecisionError(
        "INVALID_TOPIC",
        "This topic is reserved to people: an agent cannot decide it",
      )
    }
    await this.deciderOfWorkspaceOrFail(workspaceId, decider)
    const at = this.deps.now()
    const topicId = input.topicId ?? newId("topic")
    try {
      const saved = await this.topicDocs.findOneAndUpdate(
        workspaceFilter(workspaceId, { topicId }),
        {
          $set: {
            name,
            nameKey: textKey(name),
            decider,
            peopleOnly: input.peopleOnly,
            updatedAt: at,
          },
          $setOnInsert: { createdAt: at },
        },
        { upsert: input.topicId === undefined, returnDocument: "after" },
      )
      if (!saved) throw new DecisionError("UNKNOWN_TOPIC", `There is no topic ${topicId}`)
      this.deps.broadcast(workspaceId, { type: "decision.topics_changed", workspaceId })
      return asTopic(saved)
    } catch (e) {
      if (duplicateKey(e))
        throw new DecisionError("INVALID_TOPIC", `There is already a topic called "${name}"`)
      throw e
    }
  }

  private async deciderOfWorkspaceOrFail(
    workspaceId: string,
    decider: DecisionDecider | null,
  ): Promise<void> {
    if (decider?.kind === "agent") {
      const agent = await collection(this.db, COLLECTIONS.agents).findOne({
        agentId: decider.agentId,
        workspaceId,
      })
      if (!agent) throw new DecisionError("INVALID_TOPIC", "The agent is not of this workspace")
    }
    for (const userId of decider?.kind === "people" ? decider.userIds : []) {
      if (!(await canAccessWorkspace(this.db, userId, workspaceId))) {
        throw new DecisionError("INVALID_TOPIC", "A person is not a member of this workspace")
      }
    }
  }

  // -------------------------------------------------------------------------
  // Shared rules
  // -------------------------------------------------------------------------

  private async require(workspaceId: string, decisionId: string): Promise<DecisionRecord> {
    const record = await this.decisions.findOne(workspaceFilter(workspaceId, { decisionId }), {
      projection: { _id: 0 },
    })
    if (!record)
      throw new DecisionError("NOT_FOUND", `There is no decision ${decisionId} in this workspace`)
    return record
  }

  private async inForceOrFail(workspaceId: string, decisionId: string): Promise<DecisionRecord> {
    const record = await this.require(workspaceId, decisionId)
    if (record.status !== "approved")
      throw new DecisionError("INVALID_PROPOSAL", `replaces: ${decisionId} is not in force`)
    return record
  }

  async assertOpenFor(workspaceId: string, decisionId: string, userId: string): Promise<void> {
    await this.openFor(workspaceId, decisionId, userId)
  }

  private async openFor(
    workspaceId: string,
    decisionId: string,
    userId: string,
  ): Promise<DecisionRecord> {
    const record = await this.require(workspaceId, decisionId)
    await this.mayAnswerOrFail(record, userId)
    if (record.status !== "proposed")
      throw new DecisionError("RESOLVED", "This decision is already resolved")
    if (record.answer) throw new DecisionError("ALREADY_ANSWERED", "Somebody has already answered")
    return record
  }

  private writeOpen(
    record: DecisionRecord,
    guard: Filter<DecisionRecord>,
    update: UpdateFilter<DecisionRecord>,
  ): Promise<DecisionRecord | null> {
    return this.decisions.findOneAndUpdate(
      workspaceFilter(record.workspaceId, {
        ...guard,
        decisionId: record.decisionId,
        status: "proposed",
      }),
      {
        ...update,
        $set: { ...(update.$set ?? {}), updatedAt: this.deps.now() },
      } as UpdateFilter<DecisionRecord>,
      { returnDocument: "after", projection: { _id: 0 } },
    )
  }

  private async isAdmin(workspaceId: string, userId: string): Promise<boolean> {
    const workspace = await collection(this.db, COLLECTIONS.workspaces).findOne({
      workspaceId,
      status: "active",
    })
    if (!workspace) return false
    if (workspace.ownerId === userId) return true
    if (!(await canAccessWorkspace(this.db, userId, workspaceId))) return false
    const member = await collection(this.db, COLLECTIONS.workspaceMembers).findOne({
      workspaceId,
      userId,
    })
    return member?.role === "admin"
  }

  private async adminOrFail(workspaceId: string, userId: string): Promise<void> {
    if (!(await this.isAdmin(workspaceId, userId))) {
      throw new DecisionError(
        "ACCESS_DENIED",
        "Only the owner and admins of the workspace can do this",
      )
    }
  }

  /** The owner and admins always; the people of its topic. @spec DECI-REQ-5 */
  private async mayAnswer(record: DecisionRecord, userId: string): Promise<boolean> {
    if (await this.isAdmin(record.workspaceId, userId)) return true
    if (!record.topicId || !(await canAccessWorkspace(this.db, userId, record.workspaceId)))
      return false
    const topic = await this.topicDocs.findOne(
      workspaceFilter(record.workspaceId, { topicId: record.topicId }),
    )
    return topic?.decider?.kind === "people" && topic.decider.userIds.includes(userId)
  }

  private async mayAnswerOrFail(record: DecisionRecord, userId: string): Promise<void> {
    if (!(await this.mayAnswer(record, userId)))
      throw new DecisionError("NOT_DECIDER", "This decision is not yours to take")
  }

  private async topicNamed(workspaceId: string, name: string): Promise<DecisionTopicRecord> {
    const topic = await this.topicDocs.findOne(
      workspaceFilter(workspaceId, { $or: [{ topicId: name }, { nameKey: textKey(name) }] }),
    )
    if (topic) return topic
    const names = (await this.topics(workspaceId)).map((t) => t.name)
    throw new DecisionError(
      "UNKNOWN_TOPIC",
      `There is no topic "${name}". ${names.length ? `Topics: ${names.join(", ")}` : "This workspace has no topics: leave it out"}`,
    )
  }

  /** The agent of the conversation the question came from. */
  private async isItsAgent(record: DecisionRecord, agentId: string): Promise<boolean> {
    const channel = await collection(this.db, COLLECTIONS.channels).findOne(
      { channelId: record.origin.channelId, workspaceId: record.workspaceId },
      { projection: { agentId: 1 } },
    )
    return channel?.agentId === agentId
  }

  /** @spec DECI-REQ-3, DECI-REQ-12 */
  private async originOf(place: DecisionPlace): Promise<DecisionOrigin> {
    const { workspaceId, channelId, messageId } = place
    const channel = await collection(this.db, COLLECTIONS.channels).findOne({
      channelId,
      workspaceId,
    })
    if (!channel)
      throw new DecisionError(
        "INVALID_PROPOSAL",
        "origin: a decision comes from a conversation or a task of this workspace",
      )
    const node = await collection(this.db, COLLECTIONS.todoNodes).findOne({
      $or: [
        { workspaceId, channelId },
        { workspaceId, reviewChannelId: channelId },
      ],
    })
    return node
      ? {
          kind: "task",
          title: String(node.text),
          channelId,
          messageId,
          nodeId: String(node.nodeId),
        }
      : {
          kind: "conversation",
          title: String(channel.metadata?.name ?? ""),
          channelId,
          messageId,
          nodeId: null,
        }
  }

  private async profileOf(
    actor: DecisionActor,
  ): Promise<{ name: string; role: string | null; avatarUrl: string | null }> {
    if (actor.kind === "agent") {
      const agent = await collection(this.db, COLLECTIONS.agents).findOne({ agentId: actor.id })
      return {
        name: String(agent?.fullName || agent?.name || ""),
        role: agent?.role ?? null,
        avatarUrl: buildAvatarUrl(agent?.avatarUrl) ?? null,
      }
    }
    const user = await collection(this.db, COLLECTIONS.users).findOne({ userId: actor.id })
    return {
      name: String(user?.profile?.displayName ?? ""),
      role: null,
      avatarUrl: buildAvatarUrl(user?.profile?.avatarUrl) ?? null,
    }
  }

  /** Who may see it reads it again: the event carries no content. @spec DECI-REQ-8 */
  private changed(record: DecisionRecord): void {
    const { workspaceId, decisionId, status, origin } = record
    this.deps.broadcast(workspaceId, {
      type: "decision.changed",
      workspaceId,
      decisionId,
      status,
      channelId: origin.channelId,
    })
  }

  private eventOf(record: DecisionRecord): Record<string, unknown> {
    const { workspaceId, decisionId, status, question, topicId, proposedBy, answer, replaces } =
      record
    return {
      workspaceId,
      decisionId,
      status,
      question,
      topicId,
      proposedBy,
      nodeId: record.origin.nodeId,
      decided: answer?.decided ?? null,
      decidedBy: answer?.by ?? null,
      replaces,
    }
  }
}
