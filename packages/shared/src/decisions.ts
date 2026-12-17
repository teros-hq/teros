/**
 * Decisions — what an agent asks a person to decide, and the person's answer
 * (docs/specs/core/decisions.md).
 *
 * The five kinds of answer are a closed set. Each carries the words of its
 * controls, so a button says what will happen, and the sentence the card shows
 * once the person has decided. Options are identified by their label: it is what
 * the person saw, what the agent wrote and what the record keeps.
 */

import { z } from "zod"

/** The tool an agent asks with; the app draws its call as the card. @spec DECI-REQ-8 */
export const DECISION_PROPOSE_TOOL = "decision-propose"
/** @spec DECI-REQ-12 */
export const MAX_DECISION_CONTEXT = 320
/** @spec DECI-REQ-12 */
export const MAX_DECISION_DOCUMENTS = 3
/** @spec DECI-REQ-14 */
export const DECISION_UNDO_MS = 30_000

const label = z.string().trim().min(1).max(80)
const line = z.string().trim().min(1).max(160)

/**
 * What makes a button be held instead of pressed: it destroys something, or it
 * reaches somebody outside the company. @spec DECI-REQ-11, WAIT-REQ-11
 */
const held = { destroys: z.boolean().optional(), outside: z.boolean().optional() }

const option = z.object({
  label,
  /** One line: what choosing it implies. */
  detail: line,
  /** What the card says once it is chosen. */
  result: line,
  /** The button that confirms it, when the options are a list: "Set 20 a month". */
  confirm: label.optional(),
  /** Workspace path or URL, when the option has to be seen. */
  image: z.string().trim().min(1).optional(),
  ...held,
})

const button = z.object({ label, result: line, ...held })

const yesNo = z.object({
  kind: z.literal("yes-no"),
  yes: button,
  no: button,
  recommended: z.enum(["yes", "no"]),
})

const pickOne = z.object({
  kind: z.literal("pick-one"),
  options: z.array(option).min(2).max(4),
  recommended: label,
})

const pickSeveral = z.object({
  kind: z.literal("pick-several"),
  options: z
    .array(z.object({ label, detail: line }))
    .min(2)
    .max(8),
  recommended: z.array(label),
  max: z.number().int().min(1).optional(),
  /** `{}` is the number of options marked: "Stop {} channels". */
  confirm: label,
  confirmOne: label,
  result: line,
  ...held,
  /** The answer with nothing marked. Absent: at least one is needed. */
  none: button.omit({ destroys: true, outside: true }).optional(),
})

const amount = z.object({
  kind: z.literal("amount"),
  recommended: z.number(),
  min: z.number(),
  max: z.number(),
  step: z.number().positive(),
  unit: z.string().trim().min(1).max(40),
  /** What the number means: `{}` is `number * times + plus`. */
  means: z.object({ text: line, times: z.number(), plus: z.number() }),
  /** `{}` is the number. */
  confirm: label,
  result: line,
  ...held,
})

const order = z.object({
  kind: z.literal("order"),
  /** In the recommended order. */
  items: z
    .array(z.object({ label, detail: line }))
    .min(2)
    .max(8),
  confirm: label,
  result: line,
  ...held,
})

const repeated = (labels: string[]) => new Set(labels).size !== labels.length

/**
 * Three or four options without pictures are a list: pressing one marks it and
 * a button confirms. Two options, or pictures, are buttons. @spec DECI-REQ-11
 */
export const picksFromList = (ask: { options: { image?: string }[] }): boolean =>
  ask.options.length > 2 && !ask.options[0].image

/** @spec DECI-REQ-11 */
export const DecisionAskSchema = z
  .discriminatedUnion("kind", [yesNo, pickOne, pickSeveral, amount, order])
  .superRefine((ask, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message })
    if (ask.kind === "pick-one") {
      const labels = ask.options.map((o) => o.label)
      if (repeated(labels)) issue("options", "two options have the same label")
      if (!labels.includes(ask.recommended))
        issue("recommended", "must be the label of one of the options")
      const pictures = ask.options.filter((o) => o.image).length
      if (pictures && pictures !== labels.length)
        issue("options", "every option needs a picture, or none")
      if (picksFromList(ask) && ask.options.some((o) => !o.confirm))
        issue("options", 'with three or four, each needs "confirm", the words of its button')
    }
    if (ask.kind === "pick-several") {
      const labels = ask.options.map((o) => o.label)
      if (repeated(labels)) issue("options", "two options have the same label")
      if (repeated(ask.recommended) || ask.recommended.some((r) => !labels.includes(r))) {
        issue("recommended", "must be labels of the options, each once")
      }
      if (ask.max !== undefined && ask.recommended.length > ask.max)
        issue("recommended", `has more than the maximum (${ask.max})`)
      if (!ask.recommended.length && !ask.none)
        issue("recommended", 'recommends nothing: give "none" with its label and result')
    }
    if (ask.kind === "amount" && !inRange(ask, ask.recommended))
      issue("recommended", `must be between ${ask.min} and ${ask.max}`)
    if (ask.kind === "order" && repeated(ask.items.map((i) => i.label)))
      issue("items", "two items have the same label")
  })

export type DecisionAsk = z.infer<typeof DecisionAskSchema>
export type DecisionKind = DecisionAsk["kind"]

/** What the card shows between the paragraph and the controls: one short text or one picture. @spec DECI-REQ-12 */
export const DecisionPieceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().trim().min(1).max(1200) }),
  z.object({ kind: z.literal("image"), image: z.string().trim().min(1) }),
])
export type DecisionPiece = z.infer<typeof DecisionPieceSchema>

/** A document of the workspace (path) or of outside (https). @spec DECI-REQ-12 */
export const DecisionDocumentSchema = z.object({
  title: z.string().trim().min(1).max(120),
  target: z
    .string()
    .trim()
    .regex(/^(https:\/\/|\/)/, 'must be a workspace path that starts with "/" or an https address'),
})
export type DecisionDocument = z.infer<typeof DecisionDocumentSchema>

/** @spec DECI-REQ-3 */
export const DecisionProposalSchema = z
  .object({
    question: z.string().trim().min(1).max(200),
    context: z.string().trim().min(1).max(MAX_DECISION_CONTEXT),
    ask: DecisionAskSchema,
    topic: z.string().trim().min(1).optional(),
    piece: DecisionPieceSchema.optional(),
    documents: z.array(DecisionDocumentSchema).max(MAX_DECISION_DOCUMENTS).default([]),
    /** Cannot be reversed once done. @spec DECI-REQ-14 */
    irreversible: z.boolean().default(false),
    /** Id of the decision in force this one replaces. @spec DECI-REQ-1 */
    replaces: z.string().min(1).optional(),
  })
  .superRefine((p, ctx) => {
    if (p.piece && p.ask.kind === "pick-one" && p.ask.options.some((o) => o.image)) {
      ctx.addIssue({
        code: "custom",
        path: ["piece"],
        message: "the options already have pictures: a card shows one thing",
      })
    }
  })
export type DecisionProposal = z.infer<typeof DecisionProposalSchema>

/** The person's answer: yes/no, a label, labels, a number or labels in order. */
export type DecisionValue = string | number | string[]

const inRange = (ask: { min: number; max: number }, n: number) =>
  Number.isFinite(n) && n >= ask.min && n <= ask.max
const fill = (text: string, n: number) => text.replaceAll("{}", String(n))
const round = (n: number) => Number(n.toFixed(2))

export interface DecisionReading {
  /** The answer in words, as the record keeps it. */
  decided: string
  /** What the card says will happen. */
  result: string
  /** A "no", or nothing marked: the proposal is turned down. */
  rejected: boolean
}

/** @spec DECI-REQ-11 */
export function recommendedValue(ask: DecisionAsk): DecisionValue {
  return ask.kind === "order" ? ask.items.map((i) => i.label) : ask.recommended
}

/** The line under the number. @spec DECI-REQ-11 */
export function amountMeans(ask: Extract<DecisionAsk, { kind: "amount" }>, n: number): string {
  return fill(ask.means.text, round(n * ask.means.times + ask.means.plus))
}

/** The words of the button that confirms, or null when the answer cannot be confirmed. @spec DECI-REQ-11 */
export function confirmLabel(ask: DecisionAsk, value: DecisionValue): string | null {
  if (readAnswer(ask, value) === null) return null
  switch (ask.kind) {
    case "pick-several": {
      const n = (value as string[]).length
      return n === 0 ? ask.none!.label : fill(n === 1 ? ask.confirmOne : ask.confirm, n)
    }
    case "amount":
      return fill(ask.confirm, value as number)
    case "order":
      return ask.confirm
    case "pick-one":
      return ask.options.find((o) => o.label === value)?.confirm ?? null
    default:
      return null
  }
}

/** Read an answer against its question. Null when it is not a valid answer. @spec DECI-REQ-11 */
export function readAnswer(ask: DecisionAsk, value: unknown): DecisionReading | null {
  switch (ask.kind) {
    case "yes-no": {
      if (value !== "yes" && value !== "no") return null
      return { decided: ask[value].label, result: ask[value].result, rejected: value === "no" }
    }
    case "pick-one": {
      const chosen = ask.options.find((o) => o.label === value)
      return chosen ? { decided: chosen.label, result: chosen.result, rejected: false } : null
    }
    case "pick-several": {
      const labels = ask.options.map((o) => o.label)
      if (!Array.isArray(value) || repeated(value) || value.some((v) => !labels.includes(v)))
        return null
      if (ask.max !== undefined && value.length > ask.max) return null
      if (!value.length)
        return ask.none
          ? { decided: ask.none.label, result: ask.none.result, rejected: true }
          : null
      return { decided: value.join(", "), result: fill(ask.result, value.length), rejected: false }
    }
    case "amount": {
      if (typeof value !== "number" || !inRange(ask, value)) return null
      return { decided: `${value} ${ask.unit}`, result: fill(ask.result, value), rejected: false }
    }
    case "order": {
      const labels = ask.items.map((i) => i.label)
      if (!Array.isArray(value) || value.length !== labels.length || repeated(value)) return null
      if (value.some((v) => !labels.includes(v))) return null
      return {
        decided: value.map((v, i) => `${i + 1}. ${v}`).join("  "),
        result: ask.result.replaceAll("{}", value[0]),
        rejected: false,
      }
    }
  }
}

/** The options the answer left out, with what each implied. @spec DECI-REQ-1 */
export function discardedOptions(
  ask: DecisionAsk,
  value: DecisionValue,
): { label: string; reason: string }[] {
  if (ask.kind === "yes-no") {
    const other = ask[value === "yes" ? "no" : "yes"]
    return [{ label: other.label, reason: other.result }]
  }
  if (ask.kind === "pick-one")
    return ask.options
      .filter((o) => o.label !== value)
      .map((o) => ({ label: o.label, reason: o.detail }))
  if (ask.kind === "pick-several") {
    return ask.options
      .filter((o) => !(value as string[]).includes(o.label))
      .map((o) => ({ label: o.label, reason: o.detail }))
  }
  return []
}

// ---------------------------------------------------------------------------
// What the app receives
// ---------------------------------------------------------------------------

export type DecisionStatus = "proposed" | "approved" | "rejected" | "replaced"

/** One line of what was said in a card through "Something else". @spec DECI-REQ-13 */
export interface DecisionTalk {
  from: "person" | "agent"
  id: string
  name: string
  text: string
  /** The voice note the text is the transcript of. */
  audio?: { url: string; seconds: number }
  files: { name: string; url: string }[]
  at: number
}

export interface DecisionOrigin {
  kind: "conversation" | "task"
  title: string
  channelId: string
  messageId: string | null
  nodeId: string | null
}

/** A decision as one person sees it. @spec DECI-REQ-12 */
export interface DecisionCard {
  decisionId: string
  workspaceId: string
  workspaceName: string
  status: DecisionStatus
  question: string
  context: string
  /** Null when an agent took the decision by itself: nobody was asked. */
  ask: DecisionAsk | null
  piece: DecisionPiece | null
  documents: DecisionDocument[]
  irreversible: boolean
  topic: { topicId: string; name: string } | null
  proposer: {
    kind: "agent" | "user"
    id: string
    name: string
    role: string | null
    avatarUrl: string | null
  }
  /** Null for who cannot open it. @spec DECI-REQ-12 */
  origin: DecisionOrigin | null
  talk: DecisionTalk[]
  /** The person said something and the agent has not answered yet. */
  agentReading: boolean
  /** The answer given. It can be undone while the status is `proposed`. */
  answer: {
    value: DecisionValue | null
    decided: string
    result: string
    by: { kind: "user" | "agent"; id: string; name: string }
    at: number
    /** When it takes effect. */
    settlesAt: number
  } | null
  discarded: { label: string; reason: string }[]
  replaces: string | null
  replacedBy: string | null
  canAnswer: boolean
  createdAt: number
  resolvedAt: number | null
}

/**
 * The event message that tells a conversation its answers are final, and what
 * it carries. @spec DECI-REQ-4
 */
export const DECISION_ANSWERED_EVENT = "decision_answered"
export interface DecisionAnswered {
  by: { id: string; name: string }
  decisions: { decisionId: string; question: string; decided: string }[]
}

/** Who decides a topic: people, or one agent. @spec DECI-REQ-5 */
export const DecisionDeciderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("people"), userIds: z.array(z.string().min(1)).min(1) }),
  z.object({ kind: z.literal("agent"), agentId: z.string().min(1) }),
])
export type DecisionDecider = z.infer<typeof DecisionDeciderSchema>

export interface DecisionTopic {
  workspaceId: string
  topicId: string
  name: string
  /** Null: the owner and admins. */
  decider: DecisionDecider | null
  /** No agent can be its decider. */
  peopleOnly: boolean
}
