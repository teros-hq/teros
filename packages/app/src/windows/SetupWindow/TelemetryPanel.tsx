import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { ScrollView, View } from "react-native"
import { FONT_MONO } from "../../components/mca/primitives/fonts"
import { Btn, Card, Note, SectionLabel, Switch, T } from "../../components/ui/ds"
import type { TelemetryStatus } from "../../services/SetupApi"
import { getTerosClient } from "../../services/terosClientSingleton"

/**
 * Setup > Telemetry: the switch, the last report and the exact report that
 * would be sent now. Admins of a community install only.
 * @spec TELEM-REQ-12
 */
export function TelemetryPanel() {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<TelemetryStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState(false)

  const load = useCallback(() => {
    getTerosClient()
      .setup.telemetry()
      .then((s) => {
        setStatus(s)
        setFailed(false)
      })
      .catch(() => setFailed(true))
  }, [])

  useEffect(load, [load])

  const toggle = async (next: boolean) => {
    if (!status || status.locked || saving) return
    setSaving(true)
    try {
      setStatus(await getTerosClient().setup.setTelemetry(next))
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  if (!status && !failed) return null

  const last = !status?.lastSentAt
    ? t("setup.telemetry.neverSent")
    : t(status.lastAccepted ? "setup.telemetry.lastAccepted" : "setup.telemetry.lastRefused", {
        when: new Date(status.lastSentAt).toLocaleString(i18n.language),
      })

  return (
    <View testID="setup-section-telemetry">
      <SectionLabel label={t("setup.telemetry.title")} />
      {!status ? (
        <Note tone="red" icon="warning-circle">
          {t("setup.telemetry.loadFailed")}
        </Note>
      ) : (
        <Card pad>
          <View style={{ gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <T step="sm">{t("setup.telemetry.lead")}</T>
                <T step="12" tone="text3">
                  {t("setup.telemetry.never")}
                </T>
              </View>
              <View testID="setup-telemetry-switch">
                <Switch on={status.enabled} onToggle={toggle} disabled={status.locked || saving} />
              </View>
            </View>

            {status.locked ? (
              <Note tone="neutral" icon="lock-simple">
                {t(status.enabled ? "setup.telemetry.lockedOn" : "setup.telemetry.lockedOff", { variable: status.source })}
              </Note>
            ) : null}
            {failed ? (
              <Note tone="red" icon="warning-circle">
                {t("setup.telemetry.saveFailed")}
              </Note>
            ) : null}

            <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <T step="12" tone="text2" style={{ flex: 1 }} testID="setup-telemetry-last">
                {status.enabled ? last : t("setup.telemetry.off")}
              </T>
              {status.report ? (
                <Btn size="sm" variant="ghost" onPress={() => setOpen((v) => !v)}>
                  {t(open ? "setup.telemetry.hideReport" : "setup.telemetry.showReport")}
                </Btn>
              ) : null}
            </View>

            {open && status.report ? (
              <ScrollView style={{ maxHeight: 360 }} testID="setup-telemetry-report">
                <T step="12" tone="text2" selectable style={{ fontFamily: FONT_MONO }}>
                  {JSON.stringify(status.report, null, 2)}
                </T>
              </ScrollView>
            ) : null}
          </View>
        </Card>
      )}
    </View>
  )
}
