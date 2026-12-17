/**
 * Decisions domain — what a signed-in person does with the decisions of a
 * workspace (docs/specs/core/decisions.md).
 *
 * Actions: decision.list · decision.get · decision.propose · decision.answer ·
 * decision.say · decision.undo · decision.topics · decision.save-topic
 *
 * @spec DECI-REQ-2, DECI-REQ-5, DECI-REQ-7, DECI-REQ-10, DECI-REQ-13, DECI-REQ-14
 */
import type { UserId, WsHandlerContext } from "@teros/shared"
import { DecisionDeciderSchema } from "@teros/shared"
import type { Db } from "mongodb"
import { z } from "zod"
import { canAccessWorkspace, isReadOnlyMember, READ_ONLY_MEMBER, readOnlyMemberMessage } from "../../../auth/workspace-access"
import { DecisionError } from "../../../services/decisions/decision-record"
import type { DecisionService } from "../../../services/decisions/decision-service"
import { HandlerError, type WsRouter } from "../../../ws-framework/WsRouter"

export interface DecisionDomainDeps {
  db: Db
  decisions: DecisionService
  keepVoiceNote(
    userId: UserId,
    data: string,
    mimeType: string,
  ): Promise<{ url: string; text: string }>
}

const id = z.string().min(1)
const one = z.object({ workspaceId: id, decisionId: id })
const PAGE = 50

const Inputs = {
  list: z.object({
    workspaceId: id,
    status: z.array(z.enum(["proposed", "approved", "rejected", "replaced"])).min(1),
    topic: id.optional(),
    text: id.optional(),
    nodeId: id.optional(),
  }),
  propose: z.object({
    workspaceId: id,
    channelId: id,
    messageId: id.nullable(),
    proposal: z.unknown(),
  }),
  answer: one.extend({ value: z.unknown(), timeZone: z.string() }),
  say: one.extend({
    text: z.string(),
    audio: z.object({ data: id, mimeType: id, seconds: z.number().nonnegative() }).optional(),
    files: z.array(z.object({ name: id, url: id })),
  }),
  topics: z.object({ workspaceId: id }),
  saveTopic: z.object({
    workspaceId: id,
    topicId: id.optional(),
    name: id,
    decider: DecisionDeciderSchema.nullable(),
    peopleOnly: z.boolean(),
  }),
}

const WRITES = new Set(["decision.propose", "decision.save-topic"])

/** @spec DECI-REQ-10 */
export function register(
  router: WsRouter,
  { db, decisions, keepVoiceNote }: DecisionDomainDeps,
): void {
  /** Validate, check that the person is of the workspace, and say errors in one way. */
  const on = <S extends z.ZodType<{ workspaceId: string }>>(
    action: string,
    schema: S,
    run: (userId: string, data: z.infer<S>) => Promise<unknown>,
  ) =>
    router.register(action, async (ctx: WsHandlerContext, raw: unknown) => {
      const parsed = schema.safeParse(raw)
      if (!parsed.success)
        throw new HandlerError(
          "INVALID_INPUT",
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        )
      if (!(await canAccessWorkspace(db, ctx.userId, parsed.data.workspaceId))) {
        throw new HandlerError("ACCESS_DENIED", "You do not have access to this workspace")
      }
      if (WRITES.has(action) && (await isReadOnlyMember(db, ctx.userId, parsed.data.workspaceId))) {
        throw new HandlerError(READ_ONLY_MEMBER, readOnlyMemberMessage(action))
      }
      try {
        return await run(ctx.userId, parsed.data)
      } catch (e) {
        if (e instanceof DecisionError) throw new HandlerError(e.code, e.message)
        throw e
      }
    })

  on("decision.list", Inputs.list, async (userId, { workspaceId, ...filter }) => {
    const records = await decisions.list(workspaceId, { ...filter, limit: PAGE })
    return { decisions: await Promise.all(records.map((r) => decisions.card(r, userId))) }
  })
  on("decision.get", one, async (userId, d) => ({
    decision: await decisions.card(await decisions.get(d.workspaceId, d.decisionId), userId),
  }))
  on("decision.propose", Inputs.propose, async (userId, { proposal, ...place }) => ({
    decision: await decisions.card(
      await decisions.proposeAsPerson(place, userId, proposal),
      userId,
    ),
  }))
  on("decision.answer", Inputs.answer, async (userId, d) => ({
    decision: await decisions.card(
      await decisions.answer(d.workspaceId, d.decisionId, userId, d),
      userId,
    ),
  }))
  on("decision.undo", one, async (userId, d) => ({
    decision: await decisions.card(
      await decisions.undo(d.workspaceId, d.decisionId, userId),
      userId,
    ),
  }))
  on("decision.say", Inputs.say, async (userId, d) => {
    // Nothing is kept or transcribed for somebody who may not answer.
    await decisions.assertOpenFor(d.workspaceId, d.decisionId, userId)
    const note = d.audio
      ? await keepVoiceNote(userId as UserId, d.audio.data, d.audio.mimeType)
      : null
    const record = await decisions.say(d.workspaceId, d.decisionId, userId, {
      text: note ? note.text : d.text,
      ...(note && d.audio ? { audio: { url: note.url, seconds: d.audio.seconds } } : {}),
      files: d.files,
    })
    return { decision: await decisions.card(record, userId) }
  })
  on("decision.topics", Inputs.topics, async (_userId, d) => ({
    topics: await decisions.topics(d.workspaceId),
  }))
  on("decision.save-topic", Inputs.saveTopic, async (userId, { workspaceId, ...topic }) => ({
    topic: await decisions.saveTopic(workspaceId, userId, topic),
  }))
}
