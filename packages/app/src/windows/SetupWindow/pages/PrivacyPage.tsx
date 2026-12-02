import { useCallback, useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { ScrollView, View } from "react-native"
import { FONT_MONO } from "../../../components/mca/primitives/fonts"
import { Badge, Btn, Card, LGroup, LRow, Note, Page, PageHead, Switch, T, Tile } from "../../../components/ui/ds"
import type { TelemetryStatus } from "../../../services/SetupApi"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { AskIria } from "../askIria"
import type { SetupPageProps } from "./types"

function IconList({ title, items, icon, tone, testID }: { title: string; items: string[]; icon: string; tone: "accent" | "mint"; testID: string }) {
  return (
    <View testID={testID} style={{ flex: 1, minWidth: 240 }}>
      <LGroup style={{ flex: 1 }}>
        <LRow>
          <T step="base">{title}</T>
        </LRow>
        {items.map((text) => (
          <LRow key={text} gap={12} style={{ alignItems: "flex-start" }}>
            <Tile xs tone={tone} icon={icon} />
            <T step="sm" tone="text2" style={{ flex: 1 }}>
              {text}
            </T>
          </LRow>
        ))}
      </LGroup>
    </View>
  )
}

type BadgeState = { tone: "g" | "a" | "r"; key: "working" | "off" | "broken" }

function badgeFor(status: TelemetryStatus | null): BadgeState {
  if (!status || !status.enabled) return { tone: "a", key: "off" }
  if (status.lastAccepted === false) return { tone: "r", key: "broken" }
  return { tone: "g", key: "working" }
}

export default function PrivacyPage({ onBack }: SetupPageProps) {
  const { t, i18n } = useTranslation()
  const [status, setStatus] = useState<TelemetryStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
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
      .finally(() => setLoaded(true))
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

  const badge = badgeFor(status)
  const when = status?.lastSentAt ? new Date(status.lastSentAt).toLocaleString(i18n.language) : null
  const stateText = !status
    ? ""
    : status.enabled
      ? t("setup.privacy.on")
      : t("setup.privacy.off")
  const report = status?.report ? JSON.stringify(status.report, null, 2) : null

  return (
    <Page narrow>
      <Btn size="sm" variant="ghost" icon="arrow-left" testID="setup-page-back" onPress={onBack} style={{ alignSelf: "flex-start", marginBottom: 12 }}>
        {t("setup.privacy.back")}
      </Btn>
      <PageHead
        title={t("setup.privacy.title")}
        lead={t("setup.privacy.lead")}
        actions={
          status ? (
            <Badge tone={badge.tone} dot sm>
              {t(`setup.privacy.state.${badge.key}`)}
            </Badge>
          ) : undefined
        }
      />

      <View style={{ gap: 16 }} testID="setup-privacy-page">
        {loaded && !status ? (
          <Note tone="red" icon="warning-circle">
            {t("setup.privacy.loadFailed")}
          </Note>
        ) : null}

        {status ? (
          <>
            <Card pad={20}>
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <T step="base">{t("setup.privacy.switch")}</T>
                    <T step="sm" tone="text2" testID="setup-privacy-state">
                      {stateText}
                    </T>
                  </View>
                  <View testID="setup-telemetry-switch">
                    <Switch on={status.enabled} onToggle={toggle} disabled={status.locked || saving} />
                  </View>
                </View>
                {status.locked ? (
                  <Note tone="neutral" icon="lock-simple">
                    {t(status.enabled ? "setup.privacy.lockedOn" : "setup.privacy.lockedOff", { variable: status.source })}
                  </Note>
                ) : null}
                {failed ? (
                  <Note tone="red" icon="warning-circle">
                    {t("setup.privacy.saveFailed")}
                  </Note>
                ) : null}
              </View>
            </Card>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16, alignItems: "stretch" }}>
              <IconList
                title={t("setup.privacy.sent.title")}
                icon="info"
                tone="accent"
                items={[t("setup.privacy.sent.a"), t("setup.privacy.sent.b"), t("setup.privacy.sent.c"), t("setup.privacy.sent.d")]}
                testID="setup-privacy-sent"
              />
              <IconList
                title={t("setup.privacy.never.title")}
                icon="shield-check"
                tone="mint"
                items={[t("setup.privacy.never.a"), t("setup.privacy.never.b"), t("setup.privacy.never.c")]}
                testID="setup-privacy-never"
              />
            </View>

            <T step="12" tone="text3">
              {t("setup.privacy.ip")}
            </T>

            <Card pad={20}>
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                  <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
                    <T step="base">{t("setup.privacy.last.title")}</T>
                    <T step="12" tone="text2" style={{ fontFamily: FONT_MONO }} testID="setup-telemetry-last">
                      {when
                        ? t(status.lastAccepted ? "setup.privacy.last.accepted" : "setup.privacy.last.refused", { when })
                        : t("setup.privacy.last.never")}
                    </T>
                  </View>
                  {report ? (
                    <Btn size="sm" variant="sec" testID="setup-privacy-toggle-report" onPress={() => setOpen((v) => !v)}>
                      {t(open ? "setup.privacy.last.hide" : "setup.privacy.last.show")}
                    </Btn>
                  ) : null}
                </View>
                {open && report ? (
                  <View style={{ gap: 8 }}>
                    <ScrollView style={{ maxHeight: 360 }} testID="setup-telemetry-report">
                      <T step="12" tone="text2" selectable style={{ fontFamily: FONT_MONO }}>
                        {report}
                      </T>
                    </ScrollView>
                    <T step="12" tone="text3">
                      {t("setup.privacy.last.exact")}
                    </T>
                  </View>
                ) : null}
              </View>
            </Card>
          </>
        ) : null}

        <AskIria
          topic="privacy"
          questions={[
            { text: t("setup.privacy.ask.explain"), kind: "explain" },
            { text: t("setup.privacy.ask.act"), kind: "act" },
          ]}
        />
      </View>
    </Page>
  )
}
