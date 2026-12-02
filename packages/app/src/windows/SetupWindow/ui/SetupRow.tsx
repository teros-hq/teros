import type React from "react"
import { useState } from "react"
import { View } from "react-native"
import { useColors } from "../../../components/mca/primitives/useColors"
import { Btn, type BtnVariant, Card, LRow, Ph, T, Tile } from "../../../components/ui/ds"
import { type SetupStatusWord, StatusPill } from "./StatusPill"

export type SetupRowAction = {
  label: string
  onPress: () => void
  variant?: BtnVariant
  icon?: string
  testID?: string
}

export type SetupRowProps = {
  icon: string
  title: string
  status: SetupStatusWord
  statusLabel?: string
  description?: string
  now?: string
  nowTone?: "neutral" | "broken"
  action?: SetupRowAction
  onPress?: () => void
  quiet?: boolean
  testID?: string
  children?: React.ReactNode
}

const NARROW = 480

export function SetupRow(props: SetupRowProps) {
  const { icon, title, status, statusLabel, description, now, nowTone, action, onPress, quiet, testID, children } = props
  const c = useColors()
  const [width, setWidth] = useState(0)
  const narrow = width > 0 && width < NARROW
  const button = action ? (
    <Btn
      size="md"
      variant={action.variant ?? "primary"}
      icon={action.icon}
      testID={action.testID ?? (testID ? `${testID}-action` : undefined)}
      onPress={action.onPress}
      style={narrow ? { alignSelf: "flex-start" } : undefined}
    >
      {action.label}
    </Btn>
  ) : null
  const row = (
    <>
      {quiet ? <Ph name={icon} size={18} color={c.text2} /> : <Tile sm icon={icon} style={{ borderRadius: 18 }} />}
      <View style={{ flex: 1, minWidth: 0, gap: 12 }}>
        <View style={{ gap: 4, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <T step="base">{title}</T>
            <StatusPill status={status} label={statusLabel} testID={testID ? `${testID}-status` : undefined} />
          </View>
          {description ? (
            <T step="sm" tone="text2">
              {description}
            </T>
          ) : null}
          {now ? (
            <T step="12" testID={testID ? `${testID}-now` : undefined} color={nowTone === "broken" ? c.tint.r.tx : c.text2}>
              {now}
            </T>
          ) : null}
        </View>
        {narrow ? button : null}
      </View>
      {narrow ? null : button}
    </>
  )
  const align = narrow ? "flex-start" : "center"
  return (
    <View testID={testID} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {quiet ? (
        <Card nested pad onPress={onPress} style={{ flexDirection: "row", alignItems: align, gap: 16 }}>
          {row}
        </Card>
      ) : (
        <LRow onPress={onPress} padV={16} padH={16} gap={16} style={{ alignItems: align }}>
          {row}
        </LRow>
      )}
      {children ? <View style={{ paddingHorizontal: 16, paddingBottom: 16, paddingTop: quiet ? 12 : 0 }}>{children}</View> : null}
    </View>
  )
}
