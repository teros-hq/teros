/**
 * The gestures of the Tasks window's views (TASKW-REQ-16): one hook that
 * moves a task through taskGestures.ts, and the question box the views share
 * — the block reason, the reply that unblocks, the send-back note, "complete
 * all / only this one" — shown above the view with the task's title. The
 * task panel asks the same questions in its own header (TodoNodeWindowContent),
 * through the same functions.
 */
import React, { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { T } from "../../../components/ui/ds"
import { getSlice, mutate, useAppSlice } from "../data/todoStore"
import type { NodeState } from "../model/types"
import { CompleteChildrenPrompt } from "../node/Actions"
import { BlockedBox } from "../node/BlockedBox"
import { NoteBox } from "../node/NoteBox"
import { SendBackBox } from "../node/SendBackBox"
import { Btn } from "../ui/kit"
import { decideMove, gestureWrite, type Answer, type Gesture, type TaskWrite } from "./taskGestures"

/** A move waiting for its answer. */
export interface PendingQuestion {
  nodeId: string
  to: NodeState
  gesture: Gesture
}

/**
 * Move a task to a state the one way every view does; the question it asks,
 * if any, waits in `question` for `answer` or `cancel`.
 * @spec TASKW-REQ-16
 */
export function useTaskGestures(appId: string | null, onError: (message: string) => void) {
  const { t } = useTranslation()
  const [question, setQuestion] = useState<PendingQuestion | null>(null)
  const fail = useCallback((err: unknown) => onError(err instanceof Error ? err.message : String(err)), [onError])
  const write = useCallback(
    (w: TaskWrite | null) => {
      if (appId && w) mutate(appId, w.tool, w.input).catch(fail)
    },
    [appId, fail],
  )

  const move = useCallback(
    (nodeId: string, to: NodeState) => {
      if (!appId) return
      const index = getSlice(appId).index
      const node = index.byId.get(nodeId)
      if (!node) return
      const g = decideMove(index, node, to)
      if (g.kind === "none") return
      if (g.kind === "refused") {
        const name = (s: NodeState) => t(`todo.state.${s}`)
        onError(t("board.moveRefused", { from: name(g.from), to: name(g.to), allowed: g.allowed.map(name).join(", ") }))
        return
      }
      if (g.kind === "set") return write(gestureWrite(nodeId, to, g))
      setQuestion({ nodeId, to, gesture: g })
    },
    [appId, onError, t, write],
  )

  const answer = useCallback(
    (a: Answer) => {
      if (!question) return
      setQuestion(null)
      write(gestureWrite(question.nodeId, question.to, question.gesture, a))
    },
    [question, write],
  )
  const cancel = useCallback(() => setQuestion(null), [])

  // A question whose task left (deleted, archived) or already moved closes.
  const node = useAppSlice(appId, (s) => (question ? s.index.byId.get(question.nodeId) : undefined))
  useEffect(() => {
    if (!question) return
    const g = question.gesture.kind
    if (!node || node.archived) setQuestion(null)
    else if (g === "askNote" && node.state !== "review") setQuestion(null)
    else if (g === "askReply" && node.state !== "blocked") setQuestion(null)
    else if (g === "askReason" && node.state === "blocked") setQuestion(null)
    else if (g === "askComplete" && node.state === "done") setQuestion(null)
  }, [question, node])

  return { move, question, answer, cancel }
}

/** The question box above the view. @spec TASKW-REQ-16 */
export function TaskQuestion({
  appId,
  question,
  onAnswer,
  onCancel,
  onError,
}: {
  appId: string
  question: PendingQuestion
  onAnswer: (a: Answer) => void
  onCancel: () => void
  onError: (message: string) => void
}) {
  const { t } = useTranslation()
  const node = useAppSlice(appId, (s) => s.index.byId.get(question.nodeId))
  if (!node) return null
  const g = question.gesture
  return (
    <View testID="task-question" style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4, maxWidth: 652, width: "100%" }}>
      <T step="12" tone="text2" numberOfLines={1}>
        {node.text}
      </T>
      {g.kind === "askReason" ? (
        <NoteBox
          region={t("todo.stateMenu.block")}
          dot="blocked"
          header={t("todo.stateMenu.block")}
          title={t("todo.stateMenu.blockQuestion")}
          placeholder={t("todo.stateMenu.blockPlaceholder")}
          submitLabel={t("todo.stateMenu.block")}
          requireText
          autoFocus
          onSubmit={(reason) => onAnswer({ reason })}
          onCancel={onCancel}
          onError={onError}
          footer={
            <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
              <Btn sm tone="ghost" onPress={onCancel}>
                {t("todo.sendBack.cancel")}
              </Btn>
            </View>
          }
        />
      ) : g.kind === "askReply" ? (
        <View>
          <BlockedBox reason={node.blockedReason} returnsTo={node.blockedFrom} at={null} approvals={node.pendingApprovals} onReply={(reply) => onAnswer({ reply })} onError={onError} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: 6 }}>
            <Btn sm tone="ghost" onPress={onCancel}>
              {t("todo.sendBack.cancel")}
            </Btn>
          </View>
        </View>
      ) : g.kind === "askNote" ? (
        <SendBackBox onSend={(note) => onAnswer({ note })} onCancel={onCancel} onError={onError} />
      ) : g.kind === "askComplete" ? (
        <CompleteChildrenPrompt
          open={g.open.map((n) => n.text)}
          onAll={() => onAnswer({ all: true })}
          onOne={() => onAnswer({ all: false })}
          onCancel={onCancel}
        />
      ) : null}
    </View>
  )
}
