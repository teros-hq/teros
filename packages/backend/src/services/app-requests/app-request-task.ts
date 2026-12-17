/**
 * An app request, the task that waits for it and the agent that asked
 * (PREQ-REQ-3, PREQ-REQ-9).
 */
import { APP_REQUEST_ANSWERED_EVENT, type AppRequestAnswered } from "@teros/shared"
import type { Db } from "mongodb"
import { blockTask, slotOf, unblockTask } from "../task-waits"
import type { TodoAutoplayService } from "../todo-autoplay-service"
import type { AppRequestAsker, AppRequestRecord, AppRequestWords } from "./app-request-record"

/** @spec PREQ-REQ-3 */
export async function blockTaskForApp(
  db: Db,
  autoplay: TodoAutoplayService,
  request: AppRequestRecord,
  asker: AppRequestAsker,
): Promise<void> {
  if (!asker.nodeId) return
  const reason = asker.reason
    ? `Needs the app ${request.appName}: ${asker.reason}`
    : `Needs the app ${request.appName}`
  await blockTask(db, autoplay, request.workspaceId, asker.nodeId, reason, {
    kind: "agent",
    id: asker.agentId,
  })
}

const wordsOf = ({ text, files }: AppRequestWords) =>
  [text, files.map((f) => `[${f.name}](${f.url})`).join("\n")].filter(Boolean).join("\n\n")

function outcome(request: AppRequestRecord): { text: string; title: string; next: string } {
  const app = request.appName
  if (request.status === "said" && request.said) {
    const words = wordsOf(request.said)
    return {
      text: `${app}: ${words}`,
      title: "ANSWER ABOUT AN APP",
      next:
        `About the app ${app} that you asked for, the person answers in their own words:\n\n${words}\n\n` +
        "Nothing was installed, connected or given to you by this answer. Do what they say. " +
        `If it still needs ${app}, request it again.`,
    }
  }
  if (request.status === "done")
    return {
      text: `You can use ${app}`,
      title: "APP READY",
      next: `You can use ${app} now: it is installed, connected and yours to use. Go on with what needed it.`,
    }
  return {
    text: `Not ${app}, not now`,
    title: "APP NOT GIVEN",
    next:
      `The person will not give you ${app} now. Go on without it: look for another way, or say plainly what cannot be done. ` +
      "Do not request it again for this.",
  }
}

/**
 * Tell one agent how its request ended, in the conversation where it asked, and
 * send its task back to where it was. @spec PREQ-REQ-9
 */
export async function deliverAppAnswer(
  db: Db,
  autoplay: TodoAutoplayService,
  request: AppRequestRecord,
  asker: AppRequestAsker,
): Promise<void> {
  const { workspaceId } = request
  const person = request.by ?? request.userId
  const { text, title, next } = outcome(request)
  const task = asker.nodeId
    ? await unblockTask(db, autoplay, workspaceId, asker.nodeId, text, person)
    : null
  const eventData: Omit<AppRequestAnswered, "by"> = {
    requestId: asker.asked,
    app: request.appName,
    mcaId: request.mcaId,
    status: request.status as AppRequestAnswered["status"],
    said: request.said ? wordsOf(request.said) : null,
  }
  await autoplay.deliverReply(asker.channelId, person, text, slotOf(task, workspaceId), {
    eventType: APP_REQUEST_ANSWERED_EVENT,
    eventData,
    prompt:
      `[SYSTEM EVENT - ${title}]\n${next}\n\n` +
      "The conversation already shows it: do not repeat it, and do not write ids.",
  })
}
