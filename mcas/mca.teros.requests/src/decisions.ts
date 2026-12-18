/**
 * What an agent reads of the tools of decisions (docs/specs/core/decisions.md).
 * The register checks what they receive: these are only their words.
 *
 * None lets an agent answer for a person (DECI-REQ-2): `decision-respond`
 * closes only words that person sent from Teros.
 */
import type { ToolConfig } from "@teros/mca-sdk"

export const VERSION = "1.0.0"
const MAX_CONTEXT = 320
const MAX_DOCUMENTS = 3

// safeWriteHint: asking the person is never itself something to ask permission for.
const ASKS = {
  version: VERSION,
  stability: "stable",
  readOnlyHint: false,
  safeWriteHint: true,
} as const
const READS = { version: VERSION, stability: "stable", readOnlyHint: true } as const

const text = (description: string) => ({ type: "string", description })
/** @spec DECI-REQ-11, WAIT-REQ-11 */
const HELD = {
  destroys: {
    type: "boolean",
    description: "True when pressing it deletes or destroys something that cannot be recovered.",
  },
  outside: {
    type: "boolean",
    description:
      "True when pressing it makes something reach somebody outside the company: an email, a message, a publication.",
  },
}
const button = (description: string) => ({
  type: "object",
  description,
  properties: {
    label: text('What will happen: "Yes, at 23:00". Never only "OK" or "Confirm".'),
    result: text('What the card says once pressed: "Done. The app stops at 23:00."'),
    ...HELD,
  },
  required: ["label", "result"],
})

const ASK = {
  type: "object",
  description:
    "How the person answers. Every kind carries the answer you recommend. Use the fields of its kind only:\n" +
    '- yes-no: yes, no (buttons), recommended "yes" | "no". Also to approve a document.\n' +
    '- pick-one: options (2-4, each with label, detail and result), recommended (a label). Two options are two buttons that show only the label, so it starts with a verb: "Wait until Monday". ' +
    'Three or four are a list that shows label and detail; each also needs confirm, the words of its button ("Set 20 a month"). Give image when it has to be seen: then each picture has its button.\n' +
    '- pick-several: options (2-8, label and detail), recommended (labels), max?, confirm ("Stop {} channels"), confirmOne ("Stop 1 channel"), result, none? (button for choosing nothing).\n' +
    '- amount: recommended, min, max, step, unit ("€ a month"), means ({text: "Enough for about {} recordings.", times, plus}: {} is number*times+plus), confirm ("Set {} €"), result.\n' +
    "- order: items (2-8, label and detail, in the recommended order), confirm, result ({} is the first one).\n" +
    'Mark with `outside` or `destroys` the button that sends something outside or destroys something. The person holds it instead of pressing it, and the card puts "Hold to" before its words, so write them as what is done, without "yes": "Send it to the 14 customers".',
  properties: {
    kind: { type: "string", enum: ["yes-no", "pick-one", "pick-several", "amount", "order"] },
    yes: button("yes-no"),
    no: button("yes-no"),
    options: {
      type: "array",
      items: {
        type: "object",
        properties: {
          label: text("The option"),
          detail: text("One line: what it implies, without repeating the paragraph"),
          result: text("pick-one: what the card says once chosen"),
          confirm: text("pick-one of three or four: the words of its button"),
          image: text("pick-one: workspace path or https address of a picture"),
          ...HELD,
        },
        required: ["label", "detail"],
      },
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { label: text("The item"), detail: text("One line") },
        required: ["label", "detail"],
      },
    },
    recommended: {
      description: 'The answer you recommend: "yes"/"no", a label, labels or a number.',
    },
    min: { type: "number" },
    max: { type: "number" },
    step: { type: "number" },
    unit: { type: "string" },
    means: {
      type: "object",
      properties: { text: { type: "string" }, times: { type: "number" }, plus: { type: "number" } },
      required: ["text", "times", "plus"],
    },
    confirm: { type: "string" },
    confirmOne: { type: "string" },
    result: { type: "string" },
    none: button("pick-several"),
    ...HELD,
  },
  required: ["kind"],
}

const PIECE = {
  type: "object",
  description:
    'The one thing to look at before answering: {kind: "text", text} (the message to send) or {kind: "image", image}.',
  properties: {
    kind: { type: "string", enum: ["text", "image"] },
    text: { type: "string" },
    image: { type: "string" },
  },
  required: ["kind"],
}

/** @spec DECI-REQ-9, PREQ-REQ-11 */
export const DECISION_TOOLS: ({ name: string } & Omit<ToolConfig, "handler">)[] = [
  {
    name: "decision-propose",
    description:
      "Ask a person to decide. Use it for a choice that changes how others work, costs money, goes outside or is costly to undo. " +
      "Not for permission to run a tool, nor to collect data (request-user-input). " +
      "The person sees a card with the question, your paragraph and the controls, and may not know anything about the matter: write for them in their language, with everyday words and short sentences, without internal names or work jargon, and do not say what they already know, such as today's date. " +
      "In a task, the task stops until the answer arrives: end your turn. In a conversation, you are told the answer when it is final.",
    parameters: {
      type: "object",
      properties: {
        question: text("One question, answered by the controls"),
        context: text(
          `One paragraph of at most ${MAX_CONTEXT} characters: what happens, why it matters and what each side implies. Add your advice when the recommended answer does not explain itself.`,
        ),
        ask: ASK,
        topic: text(
          "What it is about, one of the topics of the workspace. Leave it out when none fits.",
        ),
        piece: PIECE,
        documents: {
          type: "array",
          maxItems: MAX_DOCUMENTS,
          items: {
            type: "object",
            properties: {
              title: text("Its name"),
              target: text('Workspace path ("/workspace/…") or https address'),
            },
            required: ["title", "target"],
          },
        },
        irreversible: {
          type: "boolean",
          description:
            "True when it cannot be reversed once done. It then takes effect the next morning at 9:00.",
        },
        replaces: text("Id of the decision in force this one changes"),
      },
      required: ["question", "context", "ask"],
    },
    annotations: ASKS,
  },
  {
    name: "decision-respond",
    description:
      "End what a person said about a decision you proposed, in their own words. Choose one outcome: " +
      '"decided" when their words settle it and it stays inside the workspace; ' +
      '"ask-again" when what they changed goes outside, costs money or cannot be undone: give the new yes-no `ask` and the changed thing in `piece`, and do nothing until they say yes; ' +
      '"answer" when they asked something: the decision stays open. ' +
      "Only for their words: what they answer with the card arrives already closed.",
    parameters: {
      type: "object",
      properties: {
        decisionId: text("The decision"),
        outcome: { type: "string", enum: ["decided", "ask-again", "answer"] },
        understood: text("decided: what was decided, as you understood it"),
        result: text("decided: what you will do, as the card says it"),
        ask: ASK,
        piece: PIECE,
        text: text("answer: your answer, short"),
      },
      required: ["decisionId", "outcome"],
    },
    annotations: ASKS,
  },
  {
    name: "decision-take",
    description:
      "Record a decision you take yourself, only on a topic you decide. Any other is proposed to a person.",
    parameters: {
      type: "object",
      properties: {
        topic: text("The topic"),
        question: text("What had to be decided"),
        decided: text("What you decided"),
        why: text("Why"),
        discarded: {
          type: "array",
          description: "The other options and why not",
          items: {
            type: "object",
            properties: { label: { type: "string" }, reason: { type: "string" } },
            required: ["label", "reason"],
          },
        },
        replaces: text("Id of the decision in force this one changes"),
      },
      required: ["topic", "question", "decided", "why", "discarded"],
    },
    annotations: ASKS,
  },
  {
    name: "decision-list",
    description:
      "List the decisions of the workspace, 50 at most. Without a status, those in force.",
    parameters: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["proposed", "approved", "rejected", "replaced"] },
        topic: text("Only this topic"),
        text: text("Only those that contain this text"),
      },
    },
    annotations: READS,
  },
  {
    name: "decision-read",
    description:
      "Read one decision: why, the options left out, who decided it and what the person said.",
    parameters: {
      type: "object",
      properties: { decisionId: text("The decision") },
      required: ["decisionId"],
    },
    annotations: READS,
  },
]
