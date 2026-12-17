/**
 * What the navbar holds in Focus mode: "Ask for something", five places and the
 * recent conversations, drawn with the navbar's own rows, rail buttons, section
 * header and conversations widget. It takes the place of the zones of pins.
 *
 * @spec FOCUS-REQ-9
 */
import { useTranslation } from "react-i18next"
import { Pressable, Text, TouchableOpacity, View } from "react-native"
import { useUiPreferencesStore } from "../../store/uiPreferencesStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { ConversationsWidget } from "../../windows/ConversationsWindow/ConversationsWidget"
import { openTasks } from "../../windows/TodoWindow/scope/openTasks"
import { colors as semantic } from "../mca/primitives/colors"
import { useColors } from "../mca/primitives/useColors"
import { RailBtn, SideItem, useNavbarStyles } from "../navbar/primitives"
import { useIsWindowOn } from "../navbar/sectionRows"
import { Ph, SecH } from "../ui/ds"
import { Halo } from "../ui/ds/Halo"
import { WaitingEntry } from "../waiting/WaitingEntry"
import { askForSomething, openPlace } from "./askRequest"

interface FocusNavProps {
  collapsed?: boolean
  /** Closes the phone's drawer. */
  onNavigate: () => void
  /** Told how many things wait, for the mark of a hidden navbar (NAV-REQ-28). */
  onCount: (count: number) => void
}

/** The navbar's "+" circle with its words: the first thing a newcomer does. */
export function AskButton({ onNavigate }: Pick<FocusNavProps, "onNavigate">) {
  const { t } = useTranslation()
  const c = useColors()
  const styles = useNavbarStyles()
  const isDark = useUiPreferencesStore((s) => s.theme) === "dark"
  const tone = isDark ? semantic.purple300 : semantic.main400
  return (
    <Pressable
      testID="focus-ask"
      accessibilityRole="button"
      onPress={() => {
        onNavigate()
        askForSomething()
      }}
      style={({ hovered }: any) => [styles.agentSwitch, hovered && { backgroundColor: c.navActive }]}
    >
      <View style={[styles.newChat, { backgroundColor: tone }]}>
        <Halo color={tone} size="md" />
        <View style={{ zIndex: 1 }}>
          <Ph name="plus" size={16} color={isDark ? "#FFFFFF" : "#201C27"} />
        </View>
      </View>
      <Text style={styles.agentSwitchName} numberOfLines={1}>
        {t("focus.ask")}
      </Text>
    </Pressable>
  )
}

/** @spec FOCUS-REQ-9 */
export function FocusNav({ collapsed = false, onNavigate, onCount }: FocusNavProps) {
  const { t } = useTranslation()
  const styles = useNavbarStyles()
  const isOn = useIsWindowOn()
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)

  const go = (type: string) => () => {
    onNavigate()
    if (type === "todo") openTasks(workspaceId, { scopeId: null })
    else openPlace(type)
  }
  const Row = collapsed ? RailBtn : SideItem
  const place = (type: string, icon: string, label: string) => (
    <Row testID={`focus-nav-${type}`} icon={icon} label={label} on={isOn(type)} onPress={go(type)} />
  )
  const places = (
    <>
      {place("home", "house", t("nav.home"))}
      <WaitingEntry collapsed={collapsed} on={isOn("waiting")} onCount={onCount} onOpen={onNavigate} />
      {place("todo", "list-checks", t("nav.todo"))}
      {place("agents", "robot", t("nav.agents"))}
      {place("apps", "cube", t("nav.apps"))}
    </>
  )

  if (collapsed) {
    return (
      <View testID="focus-nav-rail" style={styles.railNav}>
        {places}
      </View>
    )
  }
  return (
    <>
      <View testID="focus-nav" style={{ gap: 2 }}>
        {places}
      </View>
      <View>
        <SecH label={t("focus.recent")} />
        <ConversationsWidget props={{}} workspaceId={workspaceId} on={false} />
      </View>
    </>
  )
}
