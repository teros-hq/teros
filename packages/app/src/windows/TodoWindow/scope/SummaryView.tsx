/**
 * Summary (TASKW-REQ-9): the Mission view of the project (UTTV-REQ-10,
 * UTTV-REQ-7), with the project's name, description and context editable in
 * place in its hero card. Each field saves with `update-node` when it loses
 * the focus (or on Enter for the name); Esc leaves it as it was.
 */
import React, { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Pressable, TextInput, View, type TextStyle, type ViewStyle } from "react-native"
import { Field, T } from "../../../components/ui/ds"
import { MissionView } from "../../BoardWindow/MissionView"
import { mutate, useAppSlice, watchNode } from "../data/todoStore"
import { F, useTd } from "../ui/tokens"
import { web } from "../ui/todoFx"

interface Props {
  appId: string
  workspaceId: string | null
  projectId: string
  onOpenTask: (id: string) => void
  onOpenConversation: (channelId: string) => void
  onError: (message: string) => void
}

/** @spec TASKW-REQ-9 */
export function SummaryView({ appId, workspaceId, projectId, onOpenTask, onOpenConversation, onError }: Props) {
  return (
    <MissionView
      projectId={projectId}
      workspaceId={workspaceId ?? undefined}
      onOpenTask={onOpenTask}
      onOpenConversation={onOpenConversation}
      header={<ProjectEditor appId={appId} projectId={projectId} onError={onError} />}
    />
  )
}

type FieldKey = "text" | "description" | "context"

/** The project's name, description and context, each editable in place. @spec TASKW-REQ-9 */
function ProjectEditor({ appId, projectId, onError }: { appId: string; projectId: string; onError: (message: string) => void }) {
  const td = useTd()
  const { t } = useTranslation()
  useEffect(() => watchNode(appId, projectId), [appId, projectId])
  const detail = useAppSlice(appId, (s) => s.details[projectId])
  const node = useAppSlice(appId, (s) => s.index.byId.get(projectId))
  const [editing, setEditing] = useState<FieldKey | null>(null)
  const [draft, setDraft] = useState("")

  useEffect(() => setEditing(null), [projectId])

  if (!node) return null
  const values: Record<FieldKey, string | null> = {
    text: node.text,
    description: node.description,
    // A project's read carries its context (a string); null until the read arrives.
    context: detail ? detail.context : null,
  }
  const start = (k: FieldKey) => {
    setDraft(values[k] ?? "")
    setEditing(k)
  }
  const commit = (k: FieldKey) => {
    setEditing(null)
    const v = k === "text" ? draft.trim() : draft
    if (k === "text" && !v) return
    if (v === values[k]) return
    mutate(appId, "update-node", { nodeId: projectId, [k]: v }).catch((err) => onError(err instanceof Error ? err.message : String(err)))
  }
  const escape = (e: any) => {
    if (e.nativeEvent.key === "Escape") setEditing(null)
  }
  const shown = (k: FieldKey, style: { step: "2xl" | "sm"; tone: "text" | "text2"; empty: string }) => (
    <Pressable
      testID={`summary-${k}`}
      accessibilityRole="button"
      accessibilityHint={t("tasks.summary.editHint")}
      onPress={() => start(k)}
      style={({ hovered }: any) => [
        { alignSelf: "flex-start", maxWidth: "100%", borderRadius: 8, paddingVertical: 1, paddingHorizontal: 5, marginLeft: -5, backgroundColor: hovered ? td.wash : "transparent" },
        web({ cursor: "text" }) as ViewStyle,
      ]}
    >
      {values[k] ? (
        <T step={style.step} tone={style.tone} style={k === "context" ? { fontFamily: F.mono, fontSize: 12.5 } : undefined}>
          {values[k]}
        </T>
      ) : (
        <T step={style.step === "2xl" ? "2xl" : "sm"} tone="text3">
          {style.empty}
        </T>
      )}
    </Pressable>
  )

  return (
    <View testID="summary-editor" style={{ gap: 8 }}>
      {editing === "text" ? (
        <TextInput
          autoFocus
          testID="summary-text-input"
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={() => commit("text")}
          onBlur={() => commit("text")}
          onKeyPress={escape}
          accessibilityLabel={t("tasks.summary.name")}
          style={[
            { fontFamily: F.serif, fontSize: 28, lineHeight: 34, color: td.text, borderRadius: 8, paddingHorizontal: 5, marginLeft: -5, backgroundColor: td.sheet },
            web({ outlineStyle: "none", boxShadow: `0 0 0 1px ${td.ringFocus}` }) as TextStyle,
          ]}
        />
      ) : (
        shown("text", { step: "2xl", tone: "text", empty: t("tasks.summary.name") })
      )}
      {editing === "description" ? (
        <Field
          area
          autoFocus
          minHeight={64}
          testID="summary-description-input"
          value={draft}
          onChangeText={setDraft}
          onBlur={() => commit("description")}
          onKeyPress={escape}
          accessibilityLabel={t("tasks.summary.description")}
          placeholder={t("tasks.summary.descriptionEmpty")}
        />
      ) : (
        shown("description", { step: "sm", tone: "text2", empty: t("tasks.summary.descriptionEmpty") })
      )}
      <View style={{ marginTop: 4, gap: 4 }}>
        <T step="xs" tone="text3">
          {t("tasks.summary.context")}
        </T>
        {editing === "context" ? (
          <Field
            area
            mono
            autoFocus
            minHeight={110}
            testID="summary-context-input"
            value={draft}
            onChangeText={setDraft}
            onBlur={() => commit("context")}
            onKeyPress={escape}
            accessibilityLabel={t("tasks.summary.context")}
            placeholder={t("tasks.summary.contextEmpty")}
          />
        ) : values.context === null ? null : (
          shown("context", { step: "sm", tone: "text2", empty: t("tasks.summary.contextEmpty") })
        )}
      </View>
    </View>
  )
}
