/**
 * The update notice of the desktop app itself, and its switch. Shown only inside a desktop shell
 * that carries the update contract, to every person using it, whatever their role in Teros:
 * the app is theirs, on their machine.
 *
 *   - available (switch off): "Download and install";
 *   - downloading: the percentage;
 *   - downloaded: "Restart to update" — the app never restarts on its own;
 *   - a .deb install: a link to download the new package.
 *
 * @spec UPD-REQ-23 UPD-REQ-24 UPD-REQ-25 UPD-REQ-26 UPD-REQ-27
 */

import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, View } from "react-native"
import { type DesktopUpdateState, getDesktopUpdates } from "../../services/desktopBridge"
import { useColors } from "../mca/primitives/useColors"
import { Btn, IconBtn, Ph, Switch, T } from "../ui/ds"

/** The desktop app's update state, live; null outside a shell with the update contract. */
export function useDesktopUpdate(): DesktopUpdateState | null {
  const [state, setState] = useState<DesktopUpdateState | null>(null)
  useEffect(() => {
    const bridge = getDesktopUpdates()
    if (!bridge) return
    let live = true
    bridge
      .updateGetState()
      .then((s) => live && setState(s))
      .catch(() => {})
    const off = bridge.onUpdateState((s) => live && setState(s))
    return () => {
      live = false
      off()
    }
  }, [])
  return state
}

export function DesktopUpdateBanner() {
  const { t } = useTranslation()
  const c = useColors()
  const state = useDesktopUpdate()
  const [hiddenFor, setHiddenFor] = useState<string | null>(null)
  const bridge = getDesktopUpdates()
  if (!bridge || !state || !state.version || hiddenFor === `${state.phase}:${state.version}`)
    return null
  const show =
    state.phase === "available" || state.phase === "downloading" || state.phase === "downloaded"
  if (!show) return null
  const tint = c.tint.i

  return (
    <View
      testID="desktop-update-banner"
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 8,
        backgroundColor: tint.bg,
        borderBottomWidth: 1,
        borderBottomColor: tint.bd,
      }}
    >
      <Ph name="desktop" size={16} color={tint.tx} />
      <T step="sm" style={{ flex: 1, minWidth: 200 }} testID="desktop-update-text">
        {state.phase === "downloaded"
          ? t("updates.desktop.ready", { version: state.version })
          : state.phase === "downloading"
            ? t("updates.desktop.downloading", {
                version: state.version,
                percent: state.percent ?? 0,
              })
            : t("updates.desktop.available", { version: state.version })}
      </T>
      {state.phase === "available" && state.canInstall ? (
        <Btn
          testID="desktop-update-download"
          size="sm"
          variant="primary"
          onPress={() => void bridge.updateDownload()}
        >
          {t("updates.desktop.download")}
        </Btn>
      ) : null}
      {state.phase === "available" && !state.canInstall && state.downloadUrl ? (
        <Btn
          testID="desktop-update-get-package"
          size="sm"
          variant="primary"
          onPress={() => void Linking.openURL(state.downloadUrl ?? "")}
        >
          {t("updates.desktop.getPackage")}
        </Btn>
      ) : null}
      {state.phase === "downloaded" ? (
        <Btn
          testID="desktop-update-restart"
          size="sm"
          variant="primary"
          icon="arrows-clockwise"
          onPress={() => void bridge.updateRestart()}
        >
          {t("updates.desktop.restart")}
        </Btn>
      ) : null}
      <IconBtn
        testID="desktop-update-later"
        icon="x"
        plain
        sm
        title={t("updates.desktop.later")}
        onPress={() => setHiddenFor(`${state.phase}:${state.version}`)}
      />
    </View>
  )
}

/** The switch of the desktop app's automatic updates, for Setup. @spec UPD-REQ-23 */
export function DesktopUpdateSwitch() {
  const { t } = useTranslation()
  const state = useDesktopUpdate()
  const [saving, setSaving] = useState(false)
  const bridge = getDesktopUpdates()
  if (!bridge || !state) return null
  return (
    <View
      testID="desktop-update-switch-row"
      style={{ flexDirection: "row", alignItems: "center", gap: 16 }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <T step="base">{t("updates.desktop.switch")}</T>
        <T step="sm" tone="text2" testID="desktop-update-switch-state">
          {!state.canInstall
            ? t("updates.desktop.noSelfUpdate")
            : state.autoUpdate
              ? t("updates.desktop.autoOn")
              : t("updates.desktop.autoOff")}
        </T>
      </View>
      {state.canInstall ? (
        <View testID="desktop-update-switch">
          <Switch
            on={state.autoUpdate}
            disabled={saving}
            onToggle={(next: boolean) => {
              setSaving(true)
              void bridge
                .updateSetAuto(next)
                .catch(() => {})
                .finally(() => setSaving(false))
            }}
          />
        </View>
      ) : null}
    </View>
  )
}
