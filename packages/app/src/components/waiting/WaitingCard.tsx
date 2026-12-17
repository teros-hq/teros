/**
 * The card of one item of "Waiting for you", answered where it is read
 * (WAIT-REQ-5). Each kind keeps its own mechanism; this only gives it a frame
 * and, once answered, says how it ended.
 */
import { FORM_TOOL_NAME } from "@teros/shared"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useChatStore } from "../../store/chatStore"
import { useNavbarStore } from "../../store/navbarStore"
import { ToolCallBlock } from "../chat/bubbles/ToolCallBlock"
import type { ToolCall } from "../chat/bubbles/types"
import { LazyDecisionCard } from "../decisions/LazyDecisionCard"
import { openOrigin } from "../decisions/openOrigin"
import { humanToolLabel } from "../mca/primitives/utils"
import { PermissionContext, type PermissionContextValue } from "../mca/types"
import { LazyAppRequestCard } from "../requests/LazyAppRequestCard"
import { TerminalNeedRow } from "../needsYou/TerminalNeedRow"
import { T } from "../ui/ds"
import { AnsweredCard } from "./AnsweredCard"
import { AskHead, AskSheet, type Origin } from "./AskCard"
import { OwnTaskCard, QuestionCard, ReviewCard } from "./TaskCards"
import type { WaitingRow } from "./useWaiting"
import { refreshWaiting } from "./waitingStore"
import { askerOf, questionOf } from "./waitingText"

/** How it was answered, said as something that has already happened. */
export interface Outcome {
  text: string
  /** Takes the place of the question, when the question is no longer one. */
  title?: string
  /** What the person said, when it was answered in words. */
  said?: string
  denied?: boolean
  /** Which of the buttons it was, to mark it among the others. */
  chosen?: "denyAlways" | "deny" | "allowAlways" | "allow" | "accept" | "changes" | "done" | "else"
}

type Row<K extends WaitingRow["kind"]> = Extract<WaitingRow, { kind: K }>
type InConversation = Row<"permission" | "form">

/**
 * The server keeps what a conversation asks while somebody looks at it, and
 * brings it back when it is looked at again: before that it takes no answer.
 */
function useConversation(channelId: string): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let gone = false
    setReady(false)
    getTerosClient()
      .channel.subscribe(channelId)
      .then(() => !gone && setReady(true))
      .catch((e: unknown) => console.error("[waiting] could not open", channelId, e))
    return () => {
      gone = true
    }
  }, [channelId])
  return ready
}

/** The call whose card asks, as the conversation draws it. */
function toolCallOf(row: InConversation): ToolCall {
  const { tool } = row
  return row.kind === "permission"
    ? { ...tool, status: "pending_permission", permissionRequestId: row.requestId }
    : { ...tool, toolName: FORM_TOOL_NAME, status: "completed" }
}

/**
 * The conversation may be kept in memory with the question: it is answered
 * there too, so opening it does not ask again. @spec WAIT-REQ-14
 */
function settleInChat(row: Row<"permission">, allowed: boolean): void {
  const chat = useChatStore.getState()
  if (!chat.messages[row.messageId]) return
  chat.upsertToolMessage(row.messageId, row.channelId, {
    toolCallId: row.tool.toolCallId,
    status: allowed ? "running" : "failed",
    permissionRequestId: undefined,
  })
}

/** The four buttons of a permission, on the calls that the chat makes. */
function usePermission(
  row: InConversation,
  onAnswered: (outcome: Outcome) => void,
): PermissionContextValue {
  const { t } = useTranslation()
  return useMemo(() => {
    const client = getTerosClient()
    const names = { name: askerOf(row, t), tool: humanToolLabel(row.title) }
    const decide = (requestId: string, allowed: boolean, always = false) => {
      client.respondToToolPermission(requestId, allowed)
      if (row.kind === "permission") settleInChat(row, allowed)
      const side = allowed ? "allowed" : "denied"
      onAnswered({
        title: t(`waiting.permission.${side}`, names),
        text: t(`waiting.permission.${side}${always ? "Always" : "Once"}`),
        denied: !allowed,
        chosen: `${allowed ? "allow" : "deny"}${always ? "Always" : ""}` as Outcome["chosen"],
      })
      refreshWaiting()
    }
    const always = (rule: "allow" | "forbid", appId: string, toolName: string) =>
      client.app
        .updateToolPermission(appId, toolName, rule)
        .catch((e: unknown) => console.error("[waiting] could not keep the rule", toolName, e))
    return {
      onGrant: (id) => decide(id, true),
      onDeny: (id) => decide(id, false),
      onGrantAlways: (id, appId, toolName) => {
        decide(id, true, true)
        void always("allow", appId, toolName)
      },
      onDenyAlways: (id, appId, toolName) => {
        decide(id, false, true)
        void always("forbid", appId, toolName)
      },
    }
  }, [row, onAnswered, t])
}

function AskedInConversation({
  row,
  onAnswered,
}: {
  row: InConversation
  onAnswered: (outcome: Outcome) => void
}) {
  const ready = useConversation(row.channelId)
  const tool = useMemo(() => toolCallOf(row), [row])
  const callbacks = usePermission(row, onAnswered)
  return (
    <View pointerEvents={ready ? "auto" : "none"} style={{ opacity: ready ? 1 : 0.6 }}>
      <PermissionContext.Provider value={callbacks}>
        <ToolCallBlock tool={tool} />
      </PermissionContext.Provider>
    </View>
  )
}

function originOf(row: WaitingRow): Origin | null {
  if ("nodeId" in row) {
    const { workspaceId, nodeId } = row
    return { kind: "task", open: () => void openOrigin(workspaceId, { kind: "task", nodeId }) }
  }
  if (!("channelId" in row)) return null
  const messageId = "messageId" in row ? row.messageId : null
  const { workspaceId, channelId } = row
  return {
    kind: "conversation",
    open: () => void openOrigin(workspaceId, { kind: "conversation", channelId, messageId }),
  }
}

/** @spec WAIT-REQ-5 */
export function WaitingCard({
  row,
  answered,
  outcome,
  onAnswered,
}: {
  row: WaitingRow
  /** It does not wait any more, whoever answered it. */
  answered: boolean
  outcome: Outcome | null
  onAnswered: (outcome: Outcome) => void
}) {
  const { t } = useTranslation()
  const company = useNavbarStore(
    (s) => s.workspaces.find((w) => w.workspaceId === row.workspaceId)?.name ?? "",
  )
  // A decision draws its own card, also once taken: there it can be undone.
  if (row.kind === "decision") {
    return (
      <LazyDecisionCard workspaceId={row.workspaceId} decisionId={row.decisionId} place="window" />
    )
  }
  // So does the request of an app, also once it ended. @spec PREQ-REQ-6
  if (row.kind === "app") {
    return (
      <LazyAppRequestCard
        workspaceId={row.workspaceId}
        requestId={row.requestId}
        place="window"
        onEnd={onAnswered}
      />
    )
  }
  const question = questionOf(row, t)
  const body = () => {
    if (answered) return <AnsweredCard row={row} outcome={outcome} />
    switch (row.kind) {
      case "question":
        return <QuestionCard item={row} onAnswered={onAnswered} />
      case "review":
        return <ReviewCard item={row} onAnswered={onAnswered} />
      case "task":
        return <OwnTaskCard item={row} onAnswered={onAnswered} />
      default:
        return (
          <>
            <T step="xl" accessibilityRole="header">
              {question}
            </T>
            {row.kind === "terminal" ? (
              <TerminalNeedRow need={row.need} />
            ) : (
              <AskedInConversation row={row} onAnswered={onAnswered} />
            )}
          </>
        )
    }
  }
  return (
    <AskSheet testID="waiting-card" quiet={answered}>
      <AskHead
        company={company}
        askers={row.agent ? [{ ...row.agent, isAgent: true }] : []}
        origin={originOf(row)}
      />
      {body()}
    </AskSheet>
  )
}
