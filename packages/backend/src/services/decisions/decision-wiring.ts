/**
 * The register of decisions connected to the rest of Teros: tasks,
 * conversations, the live events of the app and the event bus.
 */
import type { UserId } from "@teros/shared"
import type { Db } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import type { AgentWakeUpCallback } from "../../handlers/event-handler"
import type { ChannelManager } from "../channel-manager"
import type { PubSubService } from "../pubsub-service"
import type { TodoAutoplayService } from "../todo-autoplay-service"
import type { DecisionRecord, DecisionTalkEntry } from "./decision-record"
import { DecisionService } from "./decision-service"
import { blockTaskForDecision, deliverDecisions } from "./decision-task"
import { DECISION_TOOLS } from "./decision-tools"

/** How often the answers whose time came are resolved. @spec DECI-REQ-14 */
const SETTLE_EVERY_MS = 2_000

export interface DecisionWiring {
  db: Db
  autoplay: TodoAutoplayService
  channelManager: ChannelManager
  pubSub: PubSubService
  dispatch: (event: { topic: string; payload: Record<string, unknown> }) => Promise<unknown>
  wake: AgentWakeUpCallback
}

const fileLines = (said: DecisionTalkEntry) =>
  said.files.map((f) => `[${f.name}](${f.url})`).join("\n")

/** The person's words, in the conversation that asked. @spec DECI-REQ-13 */
async function tellAgent(
  w: DecisionWiring,
  decision: DecisionRecord,
  said: DecisionTalkEntry,
  turnEnded: () => void,
): Promise<void> {
  const { channelId } = decision.origin
  const words = [said.text, fileLines(said)].filter(Boolean).join("\n\n")
  const message = {
    messageId: w.channelManager.createMessageId(),
    channelId,
    role: "user" as const,
    userId: said.id,
    sender: await w.channelManager.getUserSender(said.id as UserId),
    content: said.audio
      ? {
          type: "voice" as const,
          url: said.audio.url,
          duration: said.audio.seconds,
          transcription: words,
        }
      : { type: "text" as const, text: words },
    timestamp: said.at.toISOString(),
  } as Parameters<ChannelManager["saveMessage"]>[0]
  await w.channelManager.saveMessage(message)
  w.pubSub.broadcastToTopic(`channel:${channelId}`, { type: "message", channelId, message })

  const channel = await collection(w.db, COLLECTIONS.channels).findOne(
    { channelId },
    { projection: { agentId: 1 } },
  )
  const prompt =
    `About your question ${decision.decisionId} ("${decision.question}"), the person answers in their own words:\n\n${words}\n\n` +
    `End it now with ${DECISION_TOOLS.respond}. Until it is decided, do nothing that depends on it.`
  // The turn may last minutes: the person's request does not wait for it.
  w.wake(channelId, String(channel?.agentId), prompt, "user_message")
    .catch((err) => {
      console.error(`[decisions] could not wake the agent of ${channelId}:`, err)
    })
    .finally(turnEnded)
}

export function createDecisionService(w: DecisionWiring): DecisionService {
  return new DecisionService(w.db, {
    blockTask: (decision) => blockTaskForDecision(w.db, w.autoplay, decision),
    deliver: (decisions) => deliverDecisions(w.db, w.autoplay, decisions),
    tellAgent: (decision, said, turnEnded) => tellAgent(w, decision, said, turnEnded),
    canAccessChannel: (channelId, userId) =>
      w.channelManager.canAccessChannel(channelId as never, userId as UserId),
    broadcast: (workspaceId, event) => {
      w.pubSub.broadcastToWorkspace(workspaceId, event as never).catch((err) => {
        console.error("[decisions] broadcast failed:", err)
      })
    },
    emit: (topic, payload) => {
      w.dispatch({
        topic,
        payload: { ...payload, eventType: topic, occurredAt: new Date().toISOString() },
      }).catch((err) => {
        console.error(`[decisions] ${topic} could not be published:`, err)
      })
    },
    now: () => new Date(),
  })
}

/** Returns the function that stops it. @spec DECI-REQ-14 */
export function startSettlingDecisions(service: DecisionService): () => void {
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    service
      .settleDue()
      .catch((err) => console.error("[decisions] settling failed:", err))
      .finally(() => {
        running = false
      })
  }, SETTLE_EVERY_MS)
  return () => clearInterval(timer)
}
