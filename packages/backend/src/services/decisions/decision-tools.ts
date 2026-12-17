/**
 * What each tool of decisions does. Agents have them from Requests, the app of
 * every agent, which only forwards here (PREQ-REQ-11).
 *
 * None lets an agent answer for a person (DECI-REQ-2): `decision-respond`
 * closes only words that person sent from Teros.
 */
import { DECISION_PROPOSE_TOOL } from "@teros/shared"
import { z } from "zod"
import { DecisionError, type DecisionRecord } from "./decision-record"
import type { DecisionPlace, DecisionService } from "./decision-service"

/** @spec DECI-REQ-9 */
export const DECISION_TOOLS = {
  propose: DECISION_PROPOSE_TOOL,
  respond: "decision-respond",
  take: "decision-take",
  list: "decision-list",
  read: "decision-read",
} as const

const said = z.string().trim().min(1)
const RespondInput = z.discriminatedUnion("outcome", [
  z.object({ decisionId: said, outcome: z.literal("decided"), understood: said, result: said }),
  z.object({
    decisionId: said,
    outcome: z.literal("ask-again"),
    ask: z.unknown().optional(),
    piece: z.unknown().optional(),
  }),
  z.object({ decisionId: said, outcome: z.literal("answer"), text: said }),
])
const TakeInput = z.object({
  topic: said,
  question: said,
  decided: said,
  why: said,
  discarded: z.array(z.object({ label: said, reason: said })),
  replaces: said.optional(),
})
const ListInput = z.object({
  status: z.enum(["proposed", "approved", "rejected", "replaced"]).default("approved"),
  topic: said.optional(),
  text: said.optional(),
})
const ReadInput = z.object({ decisionId: said })

const summary = (d: DecisionRecord) => ({
  decisionId: d.decisionId,
  status: d.status,
  question: d.question,
  decided: d.answer?.decided ?? null,
  createdAt: d.createdAt.toISOString(),
})

const full = (d: DecisionRecord) => ({
  ...summary(d),
  why: d.context,
  discarded: d.discarded,
  decidedBy: d.answer?.by ?? null,
  proposedBy: d.proposedBy,
  said: d.talk.map(({ from, text: words, at }) => ({ from, text: words, at: at.toISOString() })),
  documents: d.documents,
  origin: { kind: d.origin.kind, nodeId: d.origin.nodeId },
  replaces: d.replaces,
  replacedBy: d.replacedBy,
  resolvedAt: d.resolvedAt?.toISOString() ?? null,
})

/** @spec DECI-REQ-13 */
const ALREADY_CLOSED: Partial<Record<DecisionError["code"], string>> = {
  RESOLVED: "It was already final and nothing has changed. Go on with it.",
  ALREADY_ANSWERED:
    "The person has already answered with the card. Do not start yet: you will be told when it is final.",
}

/**
 * Run a decision tool for the agent of a conversation.
 * @spec DECI-REQ-9
 */
export async function runDecisionTool(
  service: DecisionService,
  { agentId, ...place }: DecisionPlace & { agentId: string },
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const { workspaceId } = place
  switch (name) {
    case DECISION_TOOLS.propose: {
      const d = await service.propose(place, { kind: "agent", id: agentId }, input)
      return {
        ...summary(d),
        workspaceId,
        next: d.origin.nodeId
          ? "The task waits for the answer. End your turn now."
          : "You will be told when it is decided. Do nothing that depends on it.",
      }
    }
    case DECISION_TOOLS.respond: {
      const { decisionId, outcome, ...rest } = RespondInput.parse(input)
      let d: DecisionRecord
      try {
        d = await service.respond(workspaceId, decisionId, agentId, {
          kind: outcome,
          ...rest,
        } as Parameters<DecisionService["respond"]>[3])
      } catch (e) {
        // Closing what a person already closed changes nothing: it is not a failure.
        if (!(e instanceof DecisionError)) throw e
        const next = ALREADY_CLOSED[e.code]
        if (!next) throw e
        return { ...summary(await service.get(workspaceId, decisionId)), next }
      }
      return {
        ...summary(d),
        next:
          outcome === "decided"
            ? "The person can undo it for 30 seconds. Do not start yet: you will get a message when it is final."
            : "It is still open. Do nothing that depends on it.",
      }
    }
    case DECISION_TOOLS.take:
      return summary(await service.take(place, agentId, TakeInput.parse(input)))
    case DECISION_TOOLS.list: {
      const { status, ...filter } = ListInput.parse(input)
      return (await service.list(workspaceId, { status: [status], ...filter, limit: 50 })).map(
        summary,
      )
    }
    case DECISION_TOOLS.read:
      return full(await service.get(workspaceId, ReadInput.parse(input).decisionId))
    default:
      throw new Error(`Unknown decision tool ${name}`)
  }
}
