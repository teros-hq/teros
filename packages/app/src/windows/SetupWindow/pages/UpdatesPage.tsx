/**
 * Setup > Updates — for system admins of a community install: the running and available
 * versions, the last check, the automatic updates switch, "Check now", "Update now", "Schedule
 * for later" (or "Cancel schedule" once scheduled), and how the last update ended. It is there
 * whether or not the notice was closed. The install time cannot be chosen and no text says when
 * it installs: updates install at night, between 03:00 and 05:00.
 *
 * @spec UPD-REQ-6 UPD-REQ-11 UPD-REQ-14 UPD-REQ-16 UPD-REQ-19 UPD-REQ-31 UPD-REQ-37 UPD-REQ-38
 */

import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, View } from "react-native"
import { FONT_MONO } from "../../../components/mca/primitives/fonts"
import { Badge, Btn, Card, Note, Page, PageHead, Switch, T } from "../../../components/ui/ds"
import { updatesBadge, useUpdatesStore } from "../../../components/updates/updatesStore"
import type { SetupPageProps } from "./types"

export default function UpdatesPage({ onBack }: SetupPageProps) {
  const { t, i18n } = useTranslation()
  const status = useUpdatesStore((s) => s.status)
  const busy = useUpdatesStore((s) => s.busy)
  const error = useUpdatesStore((s) => s.error)
  const [loaded, setLoaded] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    useUpdatesStore
      .getState()
      .refresh()
      .finally(() => setLoaded(true))
  }, [])

  const when = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString(i18n.language) : ""
  const run = (fn: () => Promise<void>) => () => void fn().catch(() => {})
  const badge = updatesBadge(status)
  const store = useUpdatesStore.getState

  return (
    <Page narrow>
      <Btn
        size="sm"
        variant="ghost"
        icon="arrow-left"
        testID="setup-page-back"
        onPress={onBack}
        style={{ alignSelf: "flex-start", marginBottom: 12 }}
      >
        {t("updates.page.back")}
      </Btn>
      <PageHead
        title={t("updates.page.title")}
        actions={
          badge ? (
            <View testID="setup-updates-badge">
              <Badge tone={badge.tone} dot sm>
                {t(`updates.state.${badge.key}`)}
              </Badge>
            </View>
          ) : undefined
        }
      />

      <View style={{ gap: 16 }} testID="setup-updates-page">
        {loaded && !status ? (
          <Note tone="red" icon="warning-circle">
            {t("updates.page.loadFailed")}
          </Note>
        ) : null}
        {error ? (
          <Note tone="red" icon="warning-circle" testID="setup-updates-error">
            {error}
          </Note>
        ) : null}

        {status ? (
          <>
            <Card pad={20}>
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
                  <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                    <T step="12" tone="text2">
                      {t("updates.page.running")}
                    </T>
                    <T step="base" testID="setup-updates-running" style={{ fontFamily: FONT_MONO }}>
                      {status.runningVersion
                        ? `v${status.runningVersion}`
                        : t("updates.page.unknownVersion")}
                    </T>
                  </View>
                  <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                    <T step="12" tone="text2">
                      {t("updates.page.available")}
                    </T>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <T
                        step="base"
                        testID="setup-updates-available"
                        style={{ fontFamily: FONT_MONO }}
                      >
                        {status.available ? `v${status.available.version}` : t("updates.page.none")}
                      </T>
                      {status.available?.security ? (
                        <Badge tone="r" sm>
                          {t("updates.security")}
                        </Badge>
                      ) : null}
                    </View>
                  </View>
                </View>

                <T step="12" tone="text2" testID="setup-updates-last-check">
                  {status.lastCheckAt
                    ? t("updates.page.lastCheck", { when: when(status.lastCheckAt) })
                    : t("updates.page.neverChecked")}
                </T>
                {status.lastFailure &&
                (!status.lastCheckAt || status.lastFailure.at > status.lastCheckAt) ? (
                  <Note tone="amber" icon="warning" testID="setup-updates-check-failed">
                    {t("updates.page.checkFailed", {
                      when: when(status.lastFailure.at),
                      error: status.lastFailure.error,
                    })}
                  </Note>
                ) : null}
                {!status.checkEnabled ? (
                  <Note tone="neutral" icon="lock-simple" testID="setup-updates-check-off">
                    {t("updates.page.checkOff")}
                  </Note>
                ) : null}
                {!status.canUpdate ? (
                  <Note tone="neutral" icon="info">
                    {t("updates.page.cannotUpdate")}
                  </Note>
                ) : null}
                {status.blockedByLocalWork ? (
                  <Note tone="amber" icon="git-branch" testID="setup-updates-local-work">
                    {t("updates.page.localWork")}
                  </Note>
                ) : null}

                {confirming ? (
                  <Note tone="amber" icon="warning" testID="setup-updates-confirm">
                    {t("updates.banner.confirm", { version: status.available?.version ?? "" })}
                  </Note>
                ) : null}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {confirming ? (
                    <>
                      <Btn
                        testID="setup-updates-confirm-yes"
                        size="sm"
                        variant="primary"
                        disabled={busy}
                        onPress={run(async () => {
                          setConfirming(false)
                          await store().updateNow()
                        })}
                      >
                        {t("updates.banner.confirmYes")}
                      </Btn>
                      <Btn
                        testID="setup-updates-confirm-no"
                        size="sm"
                        variant="ghost"
                        onPress={() => setConfirming(false)}
                      >
                        {t("updates.banner.confirmNo")}
                      </Btn>
                    </>
                  ) : (
                    <>
                      <Btn
                        testID="setup-updates-check-now"
                        size="sm"
                        variant="sec"
                        icon="arrows-clockwise"
                        disabled={busy || !status.checkEnabled}
                        onPress={run(() => store().checkNow())}
                      >
                        {t("updates.page.checkNow")}
                      </Btn>
                      {status.available && status.canUpdate && !status.inProgress ? (
                        <Btn
                          testID="setup-updates-update-now"
                          size="sm"
                          variant="primary"
                          icon="arrow-circle-up"
                          disabled={busy}
                          onPress={() => setConfirming(true)}
                        >
                          {t("updates.updateNow")}
                        </Btn>
                      ) : null}
                      {status.canSchedule ? (
                        <Btn
                          testID="setup-updates-schedule"
                          size="sm"
                          variant="sec"
                          icon="moon"
                          disabled={busy}
                          onPress={run(() => store().scheduleTonight())}
                        >
                          {t("updates.scheduleLater")}
                        </Btn>
                      ) : null}
                      {/* Once scheduled, "Cancel schedule" takes the place of "Schedule for later" (UPD-REQ-38). */}
                      {status.installsTonight === "scheduled" ? (
                        <Btn
                          testID="setup-updates-cancel-schedule"
                          size="sm"
                          variant="sec"
                          icon="x"
                          disabled={busy}
                          onPress={run(() => store().cancelSchedule())}
                        >
                          {t("updates.cancelSchedule")}
                        </Btn>
                      ) : null}
                      {status.available?.notesUrl ? (
                        <Btn
                          testID="setup-updates-notes"
                          size="sm"
                          variant="ghost"
                          onPress={() => void Linking.openURL(status.available?.notesUrl ?? "")}
                        >
                          {t("updates.whatsNew")}
                        </Btn>
                      ) : null}
                    </>
                  )}
                </View>
                {status.inProgress ? (
                  <T step="sm" testID="setup-updates-in-progress">
                    {t("updates.banner.updating", { version: status.inProgress.version })} ·{" "}
                    {t(`updates.step.${status.inProgress.step}`, {
                      defaultValue: status.inProgress.step,
                    })}
                  </T>
                ) : null}
              </View>
            </Card>

            <Card pad={20}>
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <T step="base">{t("updates.page.auto")}</T>
                  </View>
                  <View testID="setup-updates-auto-switch">
                    <Switch
                      on={status.auto.enabled}
                      disabled={status.auto.locked || busy}
                      onToggle={(next: boolean) =>
                        void store()
                          .setAuto(next)
                          .catch(() => {})
                      }
                    />
                  </View>
                </View>
                {status.auto.locked ? (
                  <Note tone="neutral" icon="lock-simple" testID="setup-updates-auto-locked">
                    {t(status.auto.enabled ? "updates.page.lockedOn" : "updates.page.lockedOff")}
                  </Note>
                ) : null}
                {status.failedAutoVersion ? (
                  <T step="12" tone="text2">
                    {t("updates.page.failedAuto", { version: status.failedAutoVersion })}
                  </T>
                ) : null}
              </View>
            </Card>

            {status.lastUpdate ? (
              <View testID="setup-updates-last-update">
                <Card pad={20}>
                  <View style={{ gap: 6 }}>
                    <T step="base">{t("updates.page.lastUpdate")}</T>
                    <T step="sm" tone="text2">
                      {status.lastUpdate.step === "done"
                        ? t("updates.banner.done", { version: status.lastUpdate.version })
                        : t("updates.banner.failed", { version: status.lastUpdate.version })}
                      {status.lastUpdate.at ? ` · ${when(status.lastUpdate.at)}` : ""}
                    </T>
                    {status.lastUpdate.step !== "done" && status.lastUpdate.message ? (
                      <T step="12" tone="text2">
                        {status.lastUpdate.message}
                      </T>
                    ) : null}
                    {status.lastUpdate.log ? (
                      <T step="12" tone="text3" selectable style={{ fontFamily: FONT_MONO }}>
                        {t("updates.log", { path: status.lastUpdate.log })}
                      </T>
                    ) : null}
                  </View>
                </Card>
              </View>
            ) : null}
          </>
        ) : null}
      </View>
    </Page>
  )
}
