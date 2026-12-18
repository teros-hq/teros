import { describe, expect, it } from "bun:test"
import {
  amountMeans,
  confirmLabel,
  type DecisionAsk,
  DecisionAskSchema,
  DecisionProposalSchema,
  discardedOptions,
  readAnswer,
  recommendedValue,
} from "./decisions"

const ASKS: Record<DecisionAsk["kind"], DecisionAsk> = {
  "yes-no": {
    kind: "yes-no",
    yes: { label: "Yes, at 23:00", result: "The app stops at 23:00." },
    no: { label: "No, not today", result: "It does not stop today." },
    recommended: "no",
  },
  "pick-one": {
    kind: "pick-one",
    options: [
      { label: "20 a month", detail: "Nobody loses anything", result: "20 it is." },
      { label: "10 a month", detail: "Short for one in three", result: "10 it is." },
    ],
    recommended: "20 a month",
  },
  "pick-several": {
    kind: "pick-several",
    options: [
      { label: "A", detail: "a" },
      { label: "B", detail: "b" },
      { label: "C", detail: "c" },
    ],
    recommended: ["A", "B"],
    max: 2,
    confirm: "Show {} parts",
    confirmOne: "Show 1 part",
    result: "{} parts it is.",
    none: { label: "Show none", result: "None." },
  },
  amount: {
    kind: "amount",
    recommended: 60,
    min: 10,
    max: 500,
    step: 10,
    unit: "€ a month",
    means: { text: "About {} recordings.", times: 20, plus: 0 },
    confirm: "Set {} €",
    result: "The limit is {} €.",
  },
  order: {
    kind: "order",
    items: [
      { label: "First", detail: "1" },
      { label: "Second", detail: "2" },
    ],
    confirm: "Follow this order",
    result: "Starting with {}.",
  },
}

describe("the five kinds of answer", () => {
  it("[DECI-AC-11] each kind is valid and its recommended answer can be read", () => {
    for (const ask of Object.values(ASKS)) {
      expect(DecisionAskSchema.parse(ask)).toEqual(ask)
      expect(readAnswer(ask, recommendedValue(ask))).not.toBeNull()
    }
  })

  it("[DECI-AC-11] an answer outside the question is not an answer", () => {
    expect(readAnswer(ASKS["yes-no"], "maybe")).toBeNull()
    expect(readAnswer(ASKS["pick-one"], "15 a month")).toBeNull()
    expect(readAnswer(ASKS["pick-several"], ["A", "A"])).toBeNull()
    expect(readAnswer(ASKS.amount, 5)).toBeNull()
    expect(readAnswer(ASKS.amount, "60")).toBeNull()
    expect(readAnswer(ASKS.order, ["Second"])).toBeNull()
  })

  it('[DECI-AC-11] over the maximum, "pick several" cannot be confirmed', () => {
    expect(confirmLabel(ASKS["pick-several"], ["A", "B", "C"])).toBeNull()
    expect(confirmLabel(ASKS["pick-several"], ["A", "B"])).toBe("Show 2 parts")
    expect(confirmLabel(ASKS["pick-several"], ["A"])).toBe("Show 1 part")
  })

  it('a "no" and an empty selection turn the proposal down', () => {
    expect(readAnswer(ASKS["yes-no"], "no")?.rejected).toBe(true)
    expect(readAnswer(ASKS["pick-several"], [])).toEqual({
      decided: "Show none",
      result: "None.",
      rejected: true,
    })
    expect(readAnswer(ASKS["yes-no"], "yes")?.rejected).toBe(false)
  })

  it("the number and the order are put into the words of the agent", () => {
    expect(readAnswer(ASKS.amount, 80)).toEqual({
      decided: "80 € a month",
      result: "The limit is 80 €.",
      rejected: false,
    })
    expect(amountMeans(ASKS.amount as never, 80)).toBe("About 1600 recordings.")
    expect(readAnswer(ASKS.order, ["Second", "First"])?.result).toBe("Starting with Second.")
  })

  it("what was left out keeps what it implied", () => {
    expect(discardedOptions(ASKS["pick-one"], "20 a month")).toEqual([
      { label: "10 a month", reason: "Short for one in three" },
    ])
  })

  it("a recommendation that is not an answer is refused", () => {
    const bad = (ask: object) => DecisionAskSchema.safeParse(ask).success
    expect(bad({ ...ASKS["pick-one"], recommended: "x" })).toBe(false)
    expect(bad({ ...ASKS["pick-several"], recommended: ["A", "B", "C"] })).toBe(false)
    expect(bad({ ...ASKS.amount, recommended: 1 })).toBe(false)
  })
})

describe("the proposal", () => {
  const proposal = { question: "Stop the app?", context: "Three fixes wait.", ask: ASKS["yes-no"] }

  it("[DECI-AC-12] a context over 320 characters and a fourth document are refused", () => {
    expect(
      DecisionProposalSchema.safeParse({ ...proposal, context: "x".repeat(320) }).success,
    ).toBe(true)
    expect(
      DecisionProposalSchema.safeParse({ ...proposal, context: "x".repeat(321) }).success,
    ).toBe(false)
    const documents = Array.from({ length: 4 }, (_, i) => ({
      title: `d${i}`,
      target: "/workspace/a.md",
    }))
    expect(DecisionProposalSchema.safeParse({ ...proposal, documents }).success).toBe(false)
  })

  it("a document that is neither a path nor https is refused", () => {
    const documents = [{ title: "x", target: "javascript:alert(1)" }]
    expect(DecisionProposalSchema.safeParse({ ...proposal, documents }).success).toBe(false)
  })
})

describe("pick one", () => {
  const option = (label: string) => ({ label, detail: "d", result: "r" })
  const ask = (options: object[]) =>
    DecisionAskSchema.safeParse({ kind: "pick-one", options, recommended: "A" })

  it("[DECI-AC-11] three options need the words of their button; two, or pictures, do not", () => {
    expect(ask(["A", "B"].map(option)).success).toBe(true)
    expect(ask(["A", "B", "C"].map(option)).error?.issues[0].message).toContain(
      'each needs "confirm"',
    )
    expect(ask(["A", "B", "C"].map((l) => ({ ...option(l), confirm: `Set ${l}` }))).success).toBe(
      true,
    )
    expect(
      ask(["A", "B", "C"].map((l) => ({ ...option(l), image: "/workspace/a.png" }))).success,
    ).toBe(true)
  })
})
