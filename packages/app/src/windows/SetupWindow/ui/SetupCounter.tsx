import { View } from "react-native"
import { colors as semantic } from "../../../components/mca/primitives/colors"
import { useColors } from "../../../components/mca/primitives/useColors"
import { Card, Dot, T } from "../../../components/ui/ds"
import type { SetupStatusWord } from "./StatusPill"

export type SetupCounterLine = { status: SetupStatusWord; text: string }

export type SetupCounterProps = {
  label: string
  count: number
  unit: string
  segments: SetupStatusWord[]
  lines: SetupCounterLine[]
  onPress?: () => void
  testID?: string
  labelLines?: number
}

export function useStatusColor() {
  const c = useColors()
  return (status: SetupStatusWord) => (status === "broken" ? semantic.red : status === "off" ? c.text3 : semantic.green)
}

export function SetupCounter({ label, count, unit, segments, lines, onPress, testID, labelLines = 1 }: SetupCounterProps) {
  const c = useColors()
  const color = useStatusColor()
  return (
    <Card pad={20} onPress={onPress} testID={testID} accessibilityRole={onPress ? "link" : undefined} style={{ gap: 12, minHeight: 100, flexGrow: 1 }}>
      <T step="xs" tone="text2" numberOfLines={labelLines} style={{ minHeight: 12 * labelLines }} testID={testID ? `${testID}-label` : undefined}>
        {label}
      </T>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }} testID={testID ? `${testID}-number` : undefined}>
        <T step="2xl" tone={count > 0 ? "accent" : "text"} testID={testID ? `${testID}-count` : undefined}>
          {String(count)}
        </T>
        <T step="sm" tone="text2" numberOfLines={1} style={{ flexShrink: 1 }}>
          {unit}
        </T>
      </View>
      <View style={{ flexDirection: "row", gap: 4 }} testID={testID ? `${testID}-bar` : undefined}>
        {segments.map((s, i) => (
          <View key={i} style={{ flex: 1, height: 6, borderRadius: 100, backgroundColor: s === "off" ? c.wash2 : color(s) }} />
        ))}
      </View>
      <View style={{ gap: 4 }}>
        {lines.map((l, i) => (
          <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Dot color={color(l.status)} />
            <T step="sm" tone="text2" style={{ flexShrink: 1 }}>
              {l.text}
            </T>
          </View>
        ))}
      </View>
    </Card>
  )
}
