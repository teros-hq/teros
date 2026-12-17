/**
 * The screen of Focus mode: the main window and, beside it, one panel.
 *
 * @spec FOCUS-REQ-6 @spec FOCUS-REQ-7 @spec FOCUS-REQ-12
 */
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Platform, Pressable, useWindowDimensions, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useTabState } from "../../hooks/useTabState"
import { focusWindows } from "../../store/focusShell"
import { useNavbarStore } from "../../store/navbarStore"
import { type TilingWindow, useTilingStore } from "../../store/tilingStore"
import { hasUnsavedWork } from "../../store/unsavedWork"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { useColors } from "../mca/primitives/useColors"
import { MOBILE_BREAKPOINT } from "../navbar/primitives"
import { Btn, IconBtn, Ph, T } from "../ui/ds"
import { WindowContent } from "../workspace/WindowContent"
import { requestCloseWindow } from "../workspace/windowClose"
import { TOGGLE_END } from "../navbar/NavbarControls"
import { FrameMelt } from "../workspace/FrameMelt"
import { FocusHome } from "./FocusHome"

/** @spec FOCUS-REQ-6 */
export function FocusLayout() {
  const { t } = useTranslation()
  const c = useColors()
  const insets = useSafeAreaInsets()
  const phone = useWindowDimensions().width < MOBILE_BREAKPOINT
  const desktops = useTilingStore((s) => s.desktops)
  const windows = useTilingStore((s) => s.windows)
  const layoutOf = useTilingStore((s) => s.layoutRestoredForWorkspace)
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const setMobileMenuOpen = useNavbarStore((s) => s.setMobileMenuOpen)
  const navHidden = useNavbarStore((s) => s.isHidden)
  const navWide = useNavbarStore((s) => s.isExpanded && !s.isHidden)
  const { main, panel } = useMemo(() => focusWindows({ desktops, windows }), [desktops, windows])

  // A workspace never opened in Focus has no windows yet.
  const empty = !main && !!workspaceId && layoutOf === workspaceId
  useEffect(() => {
    if (empty) useTilingStore.getState().openWindow("home", { workspaceId })
  }, [empty, workspaceId])

  const back = !!main && main.type !== "home" && main.historyIndex > 0
  const goBack = () => {
    const tiling = useTilingStore.getState()
    if (panel && !hasUnsavedWork(panel.id)) tiling.closeWindow(panel.id)
    if (main) tiling.navigateBack(main.id)
  }

  return (
    <View testID="focus-layout" style={{ flex: 1, flexDirection: "row", backgroundColor: c.bgSheet }}>
      <View style={{ flex: 1, minWidth: 0, paddingTop: insets.top, display: phone && panel ? "none" : "flex" }}>
        {phone || back || navHidden ? (
          // A hidden navbar leaves its button in this corner (NAV-REQ-26).
          <View style={{ height: 44, flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 12, paddingLeft: !phone && navHidden ? TOGGLE_END : 12 }}>
            {phone ? (
              <IconBtn icon="list" plain testID="focus-menu" onPress={() => setMobileMenuOpen(true)} title={t("focus.menu")} accessibilityLabel={t("focus.menu")} />
            ) : null}
            {back ? (
              <Pressable
                testID="focus-back"
                accessibilityRole="button"
                onPress={goBack}
                style={({ hovered }: any) => ({
                  height: 36,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingLeft: 8,
                  paddingRight: 12,
                  borderRadius: 100,
                  backgroundColor: hovered ? c.wash2 : "transparent",
                })}
              >
                <Ph name="caret-left" size={16} color={c.text2} />
                <T step="base" tone="text2">
                  {t("focus.back")}
                </T>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <View style={{ flex: 1, minHeight: 0 }}>{main ? <Screen window={main} /> : null}</View>
      </View>
      {panel ? <Panel key={panel.id} window={panel} phone={phone} /> : null}
      {/* The same join with the navbar as in Advanced. */}
      {navWide && !phone && Platform.OS === "web" ? <FrameMelt side="pane" frame={c.bgFrame} sheet={c.bgSheet} /> : null}
    </View>
  )
}

/** A screen starts again when the window goes somewhere else, not when its props change. */
function Screen({ window: w }: { window: TilingWindow }) {
  const key = `${w.id}:${w.historyIndex}:${w.type}`
  if (w.type === "home") return <FocusHome key={key} />
  return <WindowContent key={key} window={w} />
}

function Panel({ window: w, phone }: { window: TilingWindow; phone: boolean }) {
  const { t } = useTranslation()
  const c = useColors()
  const insets = useSafeAreaInsets()
  const { title } = useTabState(w, true)
  const [asking, setAsking] = useState(false)
  const close = () => (hasUnsavedWork(w.id) ? setAsking(true) : requestCloseWindow(w.id))
  return (
    <View
      testID="focus-panel"
      accessibilityLabel={title}
      style={[
        { paddingTop: insets.top, backgroundColor: c.bgStep },
        phone ? { flex: 1 } : ({ width: "44%", minWidth: 380, maxWidth: 760 } as const),
      ]}
    >
      <View style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 20, paddingRight: 8 }}>
        <T step="base" ellipsis style={{ flex: 1 }}>
          {asking ? t("focus.unsavedPanel") : title}
        </T>
        {asking ? (
          <>
            <Btn variant="ghost" onPress={() => requestCloseWindow(w.id)}>
              {t("focus.discard")}
            </Btn>
            <Btn variant="sec" onPress={() => setAsking(false)}>
              {t("focus.keepEditing")}
            </Btn>
          </>
        ) : (
          <IconBtn icon="x" plain testID="focus-panel-close" onPress={close} title={t("common.close")} accessibilityLabel={t("common.close")} />
        )}
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <Screen window={w} />
      </View>
    </View>
  )
}
