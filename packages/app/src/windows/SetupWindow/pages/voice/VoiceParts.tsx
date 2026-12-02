import type { ReactNode } from "react"
import { View } from "react-native"
import { Badge, Btn, Headline, LGroup, LRow, Ph, T } from "../../../../components/ui/ds"
import { useColors } from "../../../../components/mca/primitives/useColors"
import type { BadgeTone } from "../../../../components/ui/ds/Badge"

export function VoiceHead({
  title,
  lead,
  badge,
  tone,
  back,
  onBack,
}: {
  title: string
  lead: string
  badge: string
  tone: BadgeTone
  back: string
  onBack: () => void
}) {
  return (
    <View style={{ gap: 16 }}>
      <View style={{ alignSelf: "flex-start", marginLeft: -12 }}>
        <Btn size="sm" variant="ghost" icon="arrow-left" testID="voice-back" onPress={onBack}>
          {back}
        </Btn>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
        <Headline text={title} />
        <Badge tone={tone} hi pill lg dot>
          {badge}
        </Badge>
      </View>
      <T step="lg" tone="text2" style={{ maxWidth: 640 }}>
        {lead}
      </T>
    </View>
  )
}

export function Facts({ rows }: { rows: Array<{ label: string; value: ReactNode; icon?: string }> }) {
  const c = useColors()
  return (
    <LGroup>
      {rows.map((r) => (
        <LRow key={r.label} style={{ flexWrap: "wrap" }}>
          <T step="sm" tone="text2" style={{ width: 190 }}>
            {r.label}
          </T>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 120 }}>
            {r.icon ? <Ph name={r.icon} size={16} color={c.text2} /> : null}
            {typeof r.value === "string" ? <T step="sm">{r.value}</T> : r.value}
          </View>
        </LRow>
      ))}
    </LGroup>
  )
}
