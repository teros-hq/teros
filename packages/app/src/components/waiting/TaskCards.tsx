/**
 * The cards of a task that waits for the person: the question of a blocked
 * one, the result of one in review, and one of their own (WAIT-REQ-5).
 */
import { HANDED_BACK, type WaitingItem } from "@teros/shared"
import { type ReactNode, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { audioToBase64 } from "../../hooks/chat/useChatInput"
import { getTerosClient } from "../../services/terosClientSingleton"
import { mutate, useAppSlice, watchNode } from "../../windows/TodoWindow/data/todoStore"
import { useTodoApp } from "../../windows/TodoWindow/data/useTodoApp"
import type { NodeDetail } from "../../windows/TodoWindow/model/types"
import { IOBody } from "../../windows/TodoWindow/node/IOBlocks"
import { Markdown } from "../../windows/TodoWindow/ui/Markdown"
import { useColors } from "../mca/primitives/useColors"
import { Btn, T } from "../ui/ds"
import { type Said, TellAgent } from "./TellAgent"
import type { Outcome } from "./WaitingCard"
import { askerOf } from "./waitingText"

type Item<K extends WaitingItem["kind"]> = Extract<WaitingItem, { kind: K }>
/** A call to the tasks app. */
type Step = [tool: string, input: Record<string, unknown>]

interface CardProps<K extends WaitingItem["kind"]> {
  item: Item<K>
  onAnswered: (outcome: Outcome) => void
}

/** A question longer than this is read as a paragraph under the name of the task. */
const TITLE_MAX = 140

/** What the person said, as text: it is all a task keeps. */
async function asText([text, audio, files = []]: Said): Promise<string> {
  const spoken = async () => {
    if (!audio) return ""
    const { base64Data, mimeType } = await audioToBase64(audio)
    return (await getTerosClient().channel.transcribeAudio(base64Data, mimeType)).text
  }
  return [text, await spoken(), ...files.map((f) => `[${f.originalName}](${f.url})`)]
    .filter((x) => x.trim())
    .join("\n\n")
}

/** Run the steps of an answer, one after the other, and say how it ended. */
function useAnswer(appId: string | null, onAnswered: (outcome: Outcome) => void) {
  const [sending, setSending] = useState(false)
  const [failed, setFailed] = useState(false)
  const answer = async (steps: () => Promise<{ steps: Step[]; outcome: Outcome }>) => {
    if (sending) return false
    if (!appId) {
      setFailed(true)
      return false
    }
    setSending(true)
    setFailed(false)
    try {
      const { steps: calls, outcome } = await steps()
      for (const [tool, input] of calls) await mutate(appId, tool, input)
      onAnswered(outcome)
      return true
    } catch (e) {
      console.error("[waiting] could not answer the task", e)
      setFailed(true)
      return false
    } finally {
      setSending(false)
    }
  }
  return { answer, sending, failed }
}

/** The bottom of the card: it fades while it is saved and says if it could not be. */
function Act({
  sending,
  failed,
  children,
}: {
  sending: boolean
  failed: boolean
  children: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 14, opacity: sending ? 0.6 : 1 }}>
      {children}
      {failed ? (
        <T step="sm" tone="danger" accessibilityRole="alert">
          {t("waiting.failed")}
        </T>
      ) : null}
    </View>
  )
}

const Buttons = ({ children }: { children: ReactNode }) => (
  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
    {children}
  </View>
)

const Title = ({ children }: { children: string }) => (
  <T step="xl" accessibilityRole="header">
    {children}
  </T>
)

/** The task as it is now; null until it is read, and `unread` when it could not be. */
export function useTask(item: Item<"review" | "task">) {
  const { appId, status } = useTodoApp({ workspaceId: item.workspaceId })
  useEffect(() => (appId ? watchNode(appId, item.nodeId) : undefined), [appId, item.nodeId])
  const node = useAppSlice(appId, (s) => s.details[item.nodeId] ?? null)
  const read = useAppSlice(appId, (s) => s.detailStatus[item.nodeId])
  const noApp = status === "notInstalled" || status === "error"
  return { appId, node, unread: noApp || read === "error" || read === "missing" }
}

/** Nothing is accepted or finished unseen: until the task is read, the card says so. */
export function Unseen({ unread }: { unread: boolean }) {
  const { t } = useTranslation()
  return (
    <T step="base" tone="text2" testID="waiting-unseen">
      {t(unread ? "waiting.taskFailed" : "waiting.loading")}
    </T>
  )
}

/** @spec WAIT-REQ-5 */
export function QuestionCard({ item, onAnswered }: CardProps<"question">) {
  const { t } = useTranslation()
  const { appId } = useTodoApp({ workspaceId: item.workspaceId })
  const { answer, sending, failed } = useAnswer(appId, onAnswered)
  const name = askerOf(item, t)
  const long = item.title.length > TITLE_MAX
  return (
    <>
      <Title>{long ? item.task : item.title}</Title>
      {long ? (
        <Markdown source={item.title} size={15} />
      ) : (
        <T step="base" tone="text2">
          {t("waiting.question.task", { name: item.task })}
        </T>
      )}
      <Act sending={sending} failed={failed}>
        <TellAgent
          draftKey={`waiting:${item.id}`}
          placeholder={t("waiting.question.tell", { name })}
          onSend={async (...said) => ({
            success: await answer(async () => {
              const reply = await asText(said)
              return {
                steps: [["set-state", { nodeId: item.nodeId, state: item.returnsTo, reply }]],
                outcome: { said: reply, text: t("waiting.question.sent", { name }) },
              }
            }),
          })}
        />
      </Act>
    </>
  )
}

export function Delivered({ node }: { node: NodeDetail }) {
  const { t } = useTranslation()
  const c = useColors()
  if (!node.output) {
    return (
      <T step="base" tone="text2">
        {t("waiting.review.empty")}
      </T>
    )
  }
  return (
    <View
      testID="waiting-delivered"
      style={{
        backgroundColor: c.nest,
        borderRadius: 12,
        paddingHorizontal: 16,
        paddingVertical: 14,
      }}
    >
      <IOBody io={node.output} />
    </View>
  )
}

/** @spec WAIT-REQ-5 */
export function ReviewCard({ item, onAnswered }: CardProps<"review">) {
  const { t } = useTranslation()
  const { appId, node, unread } = useTask(item)
  const { answer, sending, failed } = useAnswer(appId, onAnswered)
  const [writing, setWriting] = useState(false)
  const name = askerOf(item, t)
  const { nodeId } = item
  return (
    <>
      <Title>{item.title}</Title>
      {node ? <Delivered node={node} /> : <Unseen unread={unread} />}
      <Act sending={sending} failed={failed}>
        {writing ? (
          <TellAgent
            draftKey={`waiting:${item.id}`}
            placeholder={t("waiting.review.tell", { name })}
            onBack={() => setWriting(false)}
            onSend={async (...said) => ({
              success: await answer(async () => {
                const reply = await asText(said)
                return {
                  steps: [["set-state", { nodeId, state: "working", reply }]],
                  outcome: {
                    chosen: "changes",
                    said: reply,
                    text: t("waiting.review.sentBack", { name }),
                  },
                }
              }),
            })}
          />
        ) : (
          <Buttons>
            <Btn
              testID="waiting-accept"
              variant="primary"
              disabled={!node}
              onPress={() =>
                void answer(async () => ({
                  steps: [["set-state", { nodeId, state: "done" }]],
                  outcome: { chosen: "accept", text: t("waiting.review.accepted") },
                }))
              }
            >
              {t("waiting.review.accept")}
            </Btn>
            <Btn testID="waiting-changes" variant="sec" onPress={() => setWriting(true)}>
              {t("waiting.review.changes")}
            </Btn>
          </Buttons>
        )}
      </Act>
    </>
  )
}

/** What a task says has to be done. */
export const taskText = (node: NodeDetail) =>
  [node.description, node.instructions].filter((x) => x.trim()).join("\n\n")

/** From "planning" a task is not finished at once: it is ready first. */
const finish = (node: NodeDetail): Step[] => {
  const to = (state: string): Step => ["set-state", { nodeId: node.nodeId, state }]
  return node.allowedTransitions.includes("done") ? [to("done")] : [to("pending"), to("done")]
}

/** @spec WAIT-REQ-5 */
export function OwnTaskCard({ item, onAnswered }: CardProps<"task">) {
  const { t } = useTranslation()
  const { appId, node, unread } = useTask(item)
  const { answer, sending, failed } = useAnswer(appId, onAnswered)
  const [writing, setWriting] = useState(false)
  const { agent, nodeId } = item
  const name = askerOf(item, t)
  const text = node ? taskText(node) : ""
  return (
    <>
      <Title>{item.title}</Title>
      {node ? null : <Unseen unread={unread} />}
      {text ? <Markdown source={text} size={15} /> : null}
      {node?.input ? <IOBody io={node.input} /> : null}
      <Act sending={sending} failed={failed}>
        {writing && agent ? (
          <TellAgent
            draftKey={`waiting:${item.id}`}
            placeholder={t("waiting.task.tell", { name })}
            onBack={() => setWriting(false)}
            onSend={async (...said) => ({
              success: await answer(async () => {
                const words = await asText(said)
                return {
                  // The words go first: assigning it may start the agent at once.
                  steps: [
                    ["add-log-entry", { nodeId, text: `${HANDED_BACK}${words}` }],
                    ["assign-node", { nodeId, assignee: { kind: "agent", id: agent.agentId } }],
                  ],
                  outcome: {
                    chosen: "else",
                    said: words,
                    text: t("waiting.task.handedBack", { name }),
                  },
                }
              }),
            })}
          />
        ) : (
          <Buttons>
            <Btn
              testID="waiting-finish"
              variant="primary"
              disabled={!node}
              onPress={() =>
                node &&
                void answer(async () => ({
                  steps: finish(node),
                  outcome: { chosen: "done", text: t("waiting.task.finished") },
                }))
              }
            >
              {t("waiting.task.done")}
            </Btn>
            {agent ? (
              <Btn testID="waiting-else" variant="ghost" onPress={() => setWriting(true)}>
                {t("waiting.task.else")}
              </Btn>
            ) : null}
          </Buttons>
        )}
      </Act>
    </>
  )
}
