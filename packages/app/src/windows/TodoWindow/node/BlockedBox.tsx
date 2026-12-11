/**
 * The question a blocked task waits on, with the reply field. "Reply and
 * continue" logs the reply and moves the task back to the state it was
 * blocked from — In progress, or Review (APO-REQ-8); "Back to
 * planning" lives in the action bar (TODODH-REQ-5). A violet cloud sits
 * behind the card (live box).
 */
import React, { useState } from "react"
import { useTranslation } from "react-i18next"
import { View, type ViewStyle } from "react-native"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { Btn, Dot, Tx } from "../ui/kit"
import { tdx, web } from "../ui/todoFx"
import { useTd } from "../ui/tokens"
import type { BlockedFrom, PendingApproval } from "../model/types"
import { NoteBox } from "./NoteBox"

function ApprovalBox({ approvals, at }: { approvals: PendingApproval[]; at: string | null }) {
  const td = useTd()
  const { t } = useTranslation()
  const [answered, setAnswered] = useState<Record<string, boolean>>({})
  const answer = (requestId: string, granted: boolean) => {
    setAnswered((prev) => ({ ...prev, [requestId]: true }))
    getTerosClient().respondToToolPermission(requestId, granted)
  }
  return (
    <View
      accessibilityRole="summary"
      accessibilityLabel={t("todo.a11y.blockedRegion")}
      {...tdx("cloud")}
      style={[
        { position: "relative", marginTop: 14, borderRadius: 16, paddingTop: 14, paddingRight: 14, paddingBottom: 12, paddingLeft: 16, backgroundColor: td.card, gap: 10 },
        web({ boxShadow: `${td.cardShadow}, 0 0 0 1px ${td.ring}` }) as ViewStyle,
      ]}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Dot state="blocked" />
        <Tx f="mono" s={10} lh={14} c={td.rTx} ls={1} upper lines={1} style={{ flexShrink: 1 }}>
          {t("todo.blocked.approvalHeader")}
        </Tx>
        {at ? (
          <Tx f="mono" s={10} lh={14} c={td.txs} style={{ marginLeft: "auto" }}>
            {at}
          </Tx>
        ) : null}
      </View>
      <Tx f="serif" s={17} lh={24} c={td.text}>
        {t("todo.blocked.approvalTitle", { count: approvals.length })}
      </Tx>
      {approvals.map((a) => (
        <View key={a.requestId} testID="todo-approval" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Tx f="mono" s={12} lh={18} c={td.text} style={{ flex: 1, minWidth: 150 }}>
            {a.toolName}
          </Tx>
          <Btn sm tone="out" disabled={answered[a.requestId]} onPress={() => answer(a.requestId, false)}>
            {t("todo.blocked.deny")}
          </Btn>
          <Btn sm tone="mint" icon="check" disabled={answered[a.requestId]} onPress={() => answer(a.requestId, true)}>
            {t("todo.blocked.allow")}
          </Btn>
        </View>
      ))}
      <Tx f="mono" s={10} lh={14} c={td.txs}>
        {t("todo.blocked.approvalFooter")}
      </Tx>
    </View>
  )
}

export function BlockedBox({
  reason,
  returnsTo,
  at,
  approvals,
  onReply,
  onError,
}: {
  reason: string | null
  approvals?: PendingApproval[]
  /** Where the reply moves the task (APO-REQ-8). */
  returnsTo: BlockedFrom | null
  at: string | null
  onReply: (text: string) => void
  /** A voice note that failed (TODOAP-REQ-26). */
  onError?: (message: string) => void
}) {
  const td = useTd()
  const { t } = useTranslation()
  if (approvals && approvals.length > 0) return <ApprovalBox approvals={approvals} at={at} />
  return (
    <NoteBox
      region={t("todo.a11y.blockedRegion")}
      dot="blocked"
      header={t("todo.blocked.header")}
      headerColor={td.rTx}
      at={at}
      title={reason || t("todo.blocked.noReason")}
      placeholder={t("todo.blocked.replyPlaceholder")}
      submitLabel={t("todo.blocked.reply")}
      onSubmit={onReply}
      onError={onError}
      footer={
        <Tx f="mono" s={10} lh={14} c={td.txs}>
          {t(returnsTo === "review" ? "todo.blocked.footerReview" : "todo.blocked.footer")}
        </Tx>
      }
    />
  )
}
