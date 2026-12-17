/**
 * A decision and the task that waits for it (DECI-REQ-4): proposing blocks the
 * task with the question as its reason, and the answer sends it back to where
 * it was.
 */
import { DECISION_ANSWERED_EVENT, type DecisionAnswered } from "@teros/shared"
import type { Db } from "mongodb"
import { blockTask, slotOf, unblockTask } from "../task-waits"
import type { TodoAutoplayService } from "../todo-autoplay-service"
import type { DecisionRecord } from "./decision-record"
import { DECISION_TOOLS } from "./decision-tools"

/** @spec DECI-REQ-4 */
export async function blockTaskForDecision(
  db: Db,
  autoplay: TodoAutoplayService,
  decision: DecisionRecord,
): Promise<void> {
  const { workspaceId, origin, question, proposedBy } = decision
  if (origin.nodeId) await blockTask(db, autoplay, workspaceId, origin.nodeId, question, proposedBy)
}

const answerText = (d: DecisionRecord) => {
  const words =
    d.answer?.value === null ? d.talk.filter((t) => t.from === "person").at(-1)?.text : undefined
  return `${d.question}\n${words ? `${words}\n` : ""}→ ${d.answer?.decided}`
}

/**
 * Post the notice of the answers in the conversation that asked, wake its agent
 * with them and send its task back to where it was blocked from.
 * @spec DECI-REQ-4
 */
export async function deliverDecisions(
  db: Db,
  autoplay: TodoAutoplayService,
  decisions: DecisionRecord[],
): Promise<void> {
  const last = decisions[decisions.length - 1]
  const { workspaceId, origin, answer } = last
  const person = answer!.by.id
  const text = decisions.map(answerText).join("\n\n")
  const task = origin.nodeId
    ? await unblockTask(db, autoplay, workspaceId, origin.nodeId, text, person)
    : null
  const given: DecisionAnswered["decisions"] = decisions.map((d) => ({
    decisionId: d.decisionId,
    question: d.question,
    decided: d.answer!.decided,
  }))
  await autoplay.deliverReply(origin.channelId, person, text, slotOf(task, workspaceId), {
    eventType: DECISION_ANSWERED_EVENT,
    eventData: { decisions: given },
    prompt:
      `[SYSTEM EVENT - DECISION TAKEN]\nThe person has decided:\n\n${text}\n\n` +
      `It is final and already recorded: do not call ${DECISION_TOOLS.respond}. Go on with what depended on it. ` +
      "The conversation already shows the question and the answer: do not repeat them, and do not write ids.",
  })
}
