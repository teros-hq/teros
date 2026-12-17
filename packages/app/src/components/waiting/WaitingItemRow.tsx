import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { getDateLocale } from "../../i18n"
import { Avatar } from "../Avatar"
import { useColors } from "../mca/primitives/useColors"
import { AppIcon } from "../requests/AppIcon"
import { Ph, T } from "../ui/ds"
import { ListRow } from "./ListRow"
import { openWaiting } from "./openWaiting"
import type { WaitingRow } from "./useWaiting"
import type { Outcome } from "./WaitingCard"
import { agentsOf, metaOf, namesOf, questionOf, shortName } from "./waitingText"

/** One thing that waits: who asks, what, and since when. @spec WAIT-REQ-3 */
export function WaitingItemRow({
  row,
  on = false,
  waits = true,
  outcome,
  onPress = () => openWaiting(row.id),
}: {
  row: WaitingRow
  /** Its card is the one on screen. */
  on?: boolean
  /** False once it is answered. */
  waits?: boolean
  /** How it ended, when it was answered here. */
  outcome?: Outcome
  onPress?: () => void
}) {
  const { t } = useTranslation()
  const c = useColors()
  const names = agentsOf(row).map((a) => shortName(a.name))
  const face = () => {
    if (!waits) {
      return (
        <View
          testID="waiting-check"
          style={{
            width: 28,
            height: 28,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Ph name={outcome?.denied ? "x" : "check"} size={16} color={c.text3} />
        </View>
      )
    }
    if (row.kind === "app") return <AppIcon mcaId={row.mcaId} size={32} />
    if (row.agent) {
      return (
        <Avatar
          name={row.agent.name}
          imageUrl={row.agent.avatarUrl ?? undefined}
          size={28}
          isAgent
        />
      )
    }
    return (
      <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
        <Ph
          name={row.kind === "terminal" ? "terminal" : "check-square"}
          size={20}
          color={c.text2}
        />
      </View>
    )
  }
  return (
    <ListRow
      testID={`waiting-row-${row.id}`}
      on={on}
      faded={false}
      raised={waits}
      onPress={onPress}
      leading={face()}
    >
      {waits ? (
        <T step="base" numberOfLines={2}>
          {questionOf(row, t)}
        </T>
      ) : (
        // What is done takes one quiet line: the ones that wait are the ones to see.
        <T step="sm" tone="text3" numberOfLines={1} style={{ lineHeight: 28 }}>
          {outcome?.title ?? questionOf(row, t)}
        </T>
      )}
      {waits ? (
        <T step="sm" tone="text2">
          {metaOf(row, t, getDateLocale())}
        </T>
      ) : null}
      {row.stopped && waits ? (
        <T step="sm" color={c.tint.a.tx}>
          {t("waiting.stopped", {
            name: names.length ? namesOf(names) : t("waiting.someAgent"),
            count: names.length || 1,
          })}
        </T>
      ) : null}
    </ListRow>
  )
}
