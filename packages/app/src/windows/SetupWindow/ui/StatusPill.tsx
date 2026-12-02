import type { Requirement } from "@teros/shared"
import { useTranslation } from "react-i18next"
import { View, type ViewStyle } from "react-native"
import { Badge, type BadgeTone } from "../../../components/ui/ds"

export type SetupStatusWord = "working" | "active" | "off" | "broken"

const TONE: Record<SetupStatusWord, BadgeTone> = {
  working: "g",
  active: "g",
  off: "i",
  broken: "r",
}

export function statusWordOf(
  item: Pick<Requirement, "state"> | undefined,
  ready: "working" | "active" = "active",
): SetupStatusWord {
  if (item?.state === "ready") return ready
  if (item?.state === "broken") return "broken"
  return "off"
}

export function StatusPill({
  status,
  label,
  testID,
  style,
}: {
  status: SetupStatusWord
  label?: string
  testID?: string
  style?: ViewStyle
}) {
  const { t } = useTranslation()
  return (
    <View testID={testID} style={[{ alignSelf: "flex-start" }, style]}>
      <Badge tone={TONE[status]} lg pill dot hi>
        {label ?? t(`setup.summary.status.${status}`)}
      </Badge>
    </View>
  )
}
