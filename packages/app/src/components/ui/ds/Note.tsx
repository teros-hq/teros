import type React from "react"
import { View, type ViewStyle } from "react-native"
import { useColors } from "../../mca/primitives/useColors"
import { Ph } from "./Icon"
import { T } from "./Text"

export type NoteTone = "neutral" | "amber" | "red" | "info" | "green"

export function Note({
  tone,
  icon,
  children,
  action,
  style,
  testID,
}: {
  tone: NoteTone
  icon: string
  children: React.ReactNode
  action?: React.ReactNode
  style?: ViewStyle
  testID?: string
}) {
  const c = useColors()
  const bg =
    tone === "amber"
      ? c.tint.a.bg
      : tone === "red"
        ? c.tint.r.bg
        : tone === "info"
          ? c.tint.i.bg
          : tone === "green"
            ? c.tint.g.bg
            : c.wash
  const fg =
    tone === "amber"
      ? c.tint.a.tx
      : tone === "red"
        ? c.tint.r.tx
        : tone === "info"
          ? c.tint.i.tx
          : tone === "green"
            ? c.tint.g.tx
            : c.text2
  return (
    <View
      testID={testID}
      style={[
        {
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 10,
          padding: 12,
          paddingHorizontal: 14,
          borderRadius: 10,
          backgroundColor: bg,
        },
        style,
      ]}
    >
      <Ph name={icon} size={16} color={tone === "neutral" ? c.text3 : fg} style={{ marginTop: 1 }} />
      <T step="12" color={fg} style={{ flex: 1, lineHeight: 17 }}>
        {children}
      </T>
      {action ?? null}
    </View>
  )
}
