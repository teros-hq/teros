import type { Requirement } from "@teros/shared"
import type React from "react"
import { useTranslation } from "react-i18next"
import { View, type ViewStyle } from "react-native"
import { useColors } from "../mca/primitives/useColors"
import { Badge, type BadgeTone, LGroup, LRow, Ph, T } from "../ui/ds"
import { requirementReason, requirementTitle, requirementUnlocks } from "./requirementText"

const STATE_TONE: Record<Requirement["state"], BadgeTone> = {
  ready: "g",
  missing: "a",
  broken: "r",
  unavailable: "muted",
}

export interface RequirementListProps {
  items: readonly Requirement[]
  expandedId?: string | null
  onToggle?: (id: string) => void
  renderBody?: (item: Requirement) => React.ReactNode
  renderAction?: (item: Requirement) => React.ReactNode
  compact?: boolean
  style?: ViewStyle
}

export function RequirementRow({
  item,
  expanded,
  onToggle,
  body,
  action,
  compact,
}: {
  item: Requirement
  expanded?: boolean
  onToggle?: (id: string) => void
  body?: React.ReactNode
  action?: React.ReactNode
  compact?: boolean
}) {
  const { t } = useTranslation()
  const c = useColors()
  const unlocks = requirementUnlocks(t, item)
  const reason = item.state === "ready" ? null : requirementReason(t, item)
  const sourceLine =
    item.state === "ready" && item.kind === "app" && item.reason
      ? requirementReason(t, item)
      : item.state === "ready" && item.source === "file"
      ? t("setup.source.file")
      : item.state === "ready" && item.source === "product"
        ? t("setup.source.product")
        : null
  return (
    <View testID={`setup-row-${item.id}`}>
      <LRow
        onPress={onToggle ? () => onToggle(item.id) : undefined}
        padV={compact ? 10 : 12}
        style={{ alignItems: "flex-start" }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <T step="sm">{requirementTitle(t, item)}</T>
            {item.detail && item.state === "ready" && item.kind === "feature" ? (
              <T step="12" tone="text3">
                {item.detail}
              </T>
            ) : null}
          </View>
          {unlocks ? (
            <T step="12" tone="text2">
              {unlocks}
            </T>
          ) : null}
          {reason ? (
            <T step="12" color={item.state === "broken" ? c.tint.r.tx : c.tint.a.tx}>
              {reason}
            </T>
          ) : null}
          {sourceLine ? (
            <T step="12" tone="text3">
              {sourceLine}
            </T>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          {action ?? null}
          <Badge tone={STATE_TONE[item.state]} sm dot>
            {t(`setup.state.${item.state}`)}
          </Badge>
          {onToggle ? <Ph name={expanded ? "caret-up" : "caret-down"} size={13} color={c.text3} /> : null}
        </View>
      </LRow>
      {expanded && body ? <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>{body}</View> : null}
    </View>
  )
}

export function RequirementList({
  items,
  expandedId,
  onToggle,
  renderBody,
  renderAction,
  compact,
  style,
}: RequirementListProps) {
  if (items.length === 0) return null
  return (
    <LGroup style={style}>
      {items.map((item) => (
        <RequirementRow
          key={item.id}
          item={item}
          compact={compact}
          expanded={expandedId === item.id}
          onToggle={onToggle}
          body={expandedId === item.id && renderBody ? renderBody(item) : null}
          action={renderAction ? renderAction(item) : null}
        />
      ))}
    </LGroup>
  )
}
