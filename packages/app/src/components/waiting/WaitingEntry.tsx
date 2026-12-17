/**
 * The way in to "Waiting for you": a fixed row of the sidebar with how many
 * things wait in the open workspace, in amber (WAIT-REQ-8).
 */
import { useEffect } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { colors as semantic } from "../mca/primitives/colors"
import { useColors } from "../mca/primitives/useColors"
import { RailBtn, SideItem } from "../navbar/primitives"
import { Ph, T } from "../ui/ds"
import { openWaiting } from "./openWaiting"
import { useWaiting } from "./useWaiting"

/** How many things wait, in amber; nothing when none does. */
export function WaitingCount({ n, testID }: { n: number; testID?: string }) {
  if (!n) return null
  return (
    <View
      testID={testID}
      style={{
        minWidth: 20,
        height: 20,
        paddingHorizontal: 6,
        borderRadius: 10,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: semantic.amber,
      }}
    >
      <T step="12" color="#201C27" numberOfLines={1} style={{ lineHeight: 14, flexShrink: 0 }}>
        {n > 99 ? "99+" : String(n)}
      </T>
    </View>
  )
}

/** @spec WAIT-REQ-8 */
export function WaitingEntry({
  collapsed = false,
  on = false,
  onlyWaiting = false,
  onCount,
  onOpen,
}: {
  /** Rail: the icon with the number on it. */
  collapsed?: boolean
  /** The window is the one in front. */
  on?: boolean
  /** Where there is little room: nothing until something waits. */
  onlyWaiting?: boolean
  /** Told how many wait, for the mark of a hidden navbar (NAV-REQ-28). */
  onCount?: (n: number) => void
  onOpen?: () => void
}) {
  const { t } = useTranslation()
  const c = useColors()
  const n = useWaiting(useWorkspaceStore((s) => s.activeWorkspaceId)).rows.length
  useEffect(() => onCount?.(n), [n, onCount])
  const open = () => {
    onOpen?.()
    openWaiting()
  }
  if (onlyWaiting && !n) return null
  const title = t("waiting.title")
  if (!collapsed) {
    return (
      <SideItem
        testID="navbar-waiting"
        icon="bell"
        label={title}
        on={on}
        onPress={open}
        trailing={<WaitingCount n={n} testID="navbar-waiting-count" />}
      />
    )
  }
  return (
    <RailBtn
      testID="navbar-waiting-rail"
      label={n ? t("waiting.count", { count: n }) : title}
      on={on}
      onPress={open}
      leading={
        <View>
          <Ph name="bell" size={18} color={on ? c.accent : c.text2} />
          {n ? (
            <View
              style={{
                position: "absolute",
                top: -10,
                left: 8,
                width: 36,
                alignItems: "flex-start",
              }}
            >
              <WaitingCount n={n} testID="navbar-waiting-count" />
            </View>
          ) : null}
        </View>
      }
    />
  )
}
