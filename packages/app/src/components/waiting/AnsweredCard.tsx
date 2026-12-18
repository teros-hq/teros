/**
 * What an item of "Waiting for you" becomes once answered (WAIT-REQ-5): how it
 * ended, said as a fact and with nothing that looks like a button, and behind
 * "More info" all there was when it was asked, with what was chosen marked.
 */
import type { WaitingItem } from "@teros/shared"
import type { TFunction } from "i18next"
import { type ReactNode, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { IOBody } from "../../windows/TodoWindow/node/IOBlocks"
import { Markdown } from "../../windows/TodoWindow/ui/Markdown"
import { PermissionDetail } from "../mca/primitives"
import { colors as semantic } from "../mca/primitives/colors"
import { useColors } from "../mca/primitives/useColors"
import { humanToolLabel } from "../mca/primitives/utils"
import { Btn, Ph, T } from "../ui/ds"
import { Delivered, taskText, Unseen, useTask } from "./TaskCards"
import type { WaitingRow } from "./useWaiting"
import type { Outcome } from "./WaitingCard"
import { questionOf } from "./waitingText"

type Item<K extends WaitingItem["kind"]> = Extract<WaitingItem, { kind: K }>
type WithContext = Item<"permission" | "review" | "task" | "question">

const hasContext = (row: WaitingRow): row is WithContext =>
  ["permission", "review", "task", "question"].includes(row.kind)

/** What could be chosen, in the order of the buttons. An answer in words had none. */
function optionsOf(row: WithContext, t: TFunction): { key: Outcome["chosen"]; label: string }[] {
  switch (row.kind) {
    case "permission":
      return (["denyAlways", "deny", "allowAlways", "allow"] as const).map((key) => ({
        key,
        label: t(`mca.permission.${key}`),
      }))
    case "review":
      return (["accept", "changes"] as const).map((key) => ({
        key,
        label: t(`waiting.review.${key}`),
      }))
    case "task":
      return (row.agent ? (["done", "else"] as const) : (["done"] as const)).map((key) => ({
        key,
        label: t(`waiting.task.${key}`),
      }))
    case "question":
      return []
  }
}

function Options({ row, chosen }: { row: WithContext; chosen: Outcome["chosen"] }) {
  const { t } = useTranslation()
  const c = useColors()
  const options = optionsOf(row, t)
  if (!options.length) return null
  return (
    <View style={{ gap: 4 }}>
      <T step="sm" tone="text2">
        {t("waiting.options")}
      </T>
      <View testID="waiting-options" style={{ gap: 4 }}>
        {options.map(({ key, label }) => {
          const on = key === chosen
          return (
            <View
              key={key}
              testID={on ? "waiting-chosen" : undefined}
              accessibilityLabel={on ? t("waiting.chosen", { option: label }) : label}
              style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 24 }}
            >
              <View style={{ width: 16 }}>
                {on ? <Ph name="check" size={16} weight="bold" color={c.text} /> : null}
              </View>
              <T step="base" tone={on ? "text" : "text3"}>
                {label}
              </T>
            </View>
          )
        })}
      </View>
    </View>
  )
}

/** The task as it was read to answer it. */
function TaskContext({ row }: { row: Item<"review" | "task"> }) {
  const { node, unread } = useTask(row)
  if (!node) return <Unseen unread={unread} />
  if (row.kind === "review") return <Delivered node={node} />
  const text = taskText(node)
  return (
    <>
      {text ? <Markdown source={text} size={15} /> : null}
      {node.input ? <IOBody io={node.input} /> : null}
    </>
  )
}

function Asked({ row }: { row: WithContext }): ReactNode {
  const { t } = useTranslation()
  const c = useColors()
  switch (row.kind) {
    case "permission": {
      const { tool } = row
      return (
        <>
          <T step="base">{questionOf(row, t)}</T>
          <View
            style={{
              backgroundColor: c.nest,
              borderRadius: 12,
              paddingHorizontal: 16,
              paddingVertical: 14,
            }}
          >
            <PermissionDetail
              toolName={tool.toolName}
              appId={tool.appId}
              mcaId={tool.mcaId}
              input={tool.input as Record<string, unknown> | undefined}
              irreversible={tool.irreversible}
              fallbackText={humanToolLabel(tool.toolName)}
            />
          </View>
        </>
      )
    }
    case "question":
      return <Markdown source={row.title} size={15} />
    default:
      return <TaskContext row={row} />
  }
}

/** @spec WAIT-REQ-5 */
export function AnsweredCard({ row, outcome }: { row: WaitingRow; outcome: Outcome | null }) {
  const { t } = useTranslation()
  const c = useColors()
  const [more, setMore] = useState(false)
  // The question of a blocked task is in "More info", whole: here goes the name of the task.
  const title = outcome?.title ?? (row.kind === "question" ? row.task : questionOf(row, t))
  return (
    <>
      <View testID="waiting-answered" style={{ gap: 12 }}>
        <T step="xl" accessibilityRole="header">
          {title}
        </T>
        {outcome?.said ? (
          <View style={{ gap: 2 }}>
            <T step="sm" tone="text2">
              {t("decisions.you")}
            </T>
            <T step="base">{outcome.said}</T>
          </View>
        ) : null}
        <View
          accessibilityLiveRegion="polite"
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}
        >
          {outcome ? (
            <View style={{ height: 22, justifyContent: "center" }}>
              <Ph
                name={outcome.denied ? "x" : "check"}
                size={16}
                weight="bold"
                color={outcome.denied ? c.text3 : semantic.green}
              />
            </View>
          ) : null}
          <T step="base" tone="text2" style={{ flex: 1, minWidth: 0 }}>
            {outcome?.text ?? t("waiting.gone")}
          </T>
        </View>
      </View>
      {hasContext(row) ? (
        <>
          <Btn
            testID="waiting-more"
            variant="ghost"
            size="sm"
            iconRight={more ? "caret-up" : "caret-down"}
            aria-expanded={more}
            onPress={() => setMore(!more)}
            style={{ alignSelf: "flex-start", marginLeft: -12, marginVertical: -8 }}
          >
            {t(more ? "decisions.lessInfo" : "decisions.moreInfo")}
          </Btn>
          {more ? (
            <View
              testID="waiting-context"
              style={{ gap: 16, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 16 }}
            >
              <Asked row={row} />
              <Options row={row} chosen={outcome?.chosen} />
            </View>
          ) : null}
        </>
      ) : null}
    </>
  )
}
