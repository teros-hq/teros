/**
 * UpdateBanner — the update notice of a community install, for system admins only.
 *
 * One strip at the top of the workspace, next to ImpersonationBanner, with one of four states:
 *   - a version is available: version, security mark, "What's new", "Schedule for later" (or
 *     "Cancel schedule" once scheduled), "Update now", close. No text says when it installs;
 *   - confirming: says Teros restarts for everyone and running turns stop, then starts;
 *   - updating: the step, kept through the backend's restart;
 *   - the result of the last update: "Updated to vX", or the failure with its log path.
 * Anyone who is not a system admin of a community install renders nothing and asks nothing.
 *
 * @spec UPD-REQ-10 UPD-REQ-11 UPD-REQ-12 UPD-REQ-19 UPD-REQ-37 UPD-REQ-38
 */

import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Linking, View } from "react-native"
import { useAuthStore } from "../../store/authStore"
import { useColors } from "../mca/primitives/useColors"
import { Badge, Btn, IconBtn, Ph, T } from "../ui/ds"
import { mayUseUpdates, useUpdatesStore } from "./updatesStore"

/** How often the notice asks again while nothing runs, and while an update runs. */
export const REFRESH_MS = 30 * 60_000
export const UPDATING_REFRESH_MS = 5_000

export function UpdateBanner() {
  const user = useAuthStore((s) => s.user)
  const allowed = mayUseUpdates(user)
  const status = useUpdatesStore((s) => s.status)
  const updating = useUpdatesStore((s) => s.updating)

  useEffect(() => {
    if (!allowed) return
    const { refresh } = useUpdatesStore.getState()
    void refresh()
    const timer = setInterval(() => void refresh(), updating ? UPDATING_REFRESH_MS : REFRESH_MS)
    return () => clearInterval(timer)
  }, [allowed, updating])

  if (!allowed || !status) return null
  if (updating || status.inProgress)
    return (
      <Updating
        version={status.inProgress?.version ?? status.available?.version ?? ""}
        step={status.inProgress?.step ?? "preparing"}
      />
    )
  if (status.showResult && status.lastUpdate) return <Result />
  if (status.showNotice && status.available) return <Available />
  return null
}

function Strip({
  tone,
  icon,
  children,
  testID,
}: {
  tone: "i" | "g" | "r" | "a"
  icon: string
  children: React.ReactNode
  testID: string
}) {
  const c = useColors()
  const tint = c.tint[tone]
  return (
    <View
      testID={testID}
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
      <Ph name={icon} size={16} color={tint.tx} />
      {children}
    </View>
  )
}

function Available() {
  const { t } = useTranslation()
  const status = useUpdatesStore((s) => s.status)
  const busy = useUpdatesStore((s) => s.busy)
  const error = useUpdatesStore((s) => s.error)
  const [confirming, setConfirming] = useState(false)
  const available = status?.available
  if (!status || !available) return null

  const start = async () => {
    try {
      await useUpdatesStore.getState().updateNow()
    } catch {
      // The error is in the store and shown below.
    }
    setConfirming(false)
  }

  if (confirming) {
    return (
      <Strip tone="a" icon="warning" testID="update-banner-confirm">
        <T step="sm" style={{ flex: 1, minWidth: 200 }}>
          {t("updates.banner.confirm", { version: available.version })}
        </T>
        <Btn
          testID="update-banner-confirm-yes"
          size="sm"
          variant="primary"
          disabled={busy}
          onPress={start}
        >
          {t("updates.banner.confirmYes")}
        </Btn>
        <Btn
          testID="update-banner-confirm-no"
          size="sm"
          variant="ghost"
          disabled={busy}
          onPress={() => setConfirming(false)}
        >
          {t("updates.banner.confirmNo")}
        </Btn>
      </Strip>
    )
  }

  return (
    <Strip
      tone={available.security ? "r" : "i"}
      icon={available.security ? "shield-warning" : "arrow-circle-up"}
      testID="update-banner"
    >
      <View
        style={{
          flex: 1,
          minWidth: 200,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <T step="sm" testID="update-banner-title">
          {t("updates.banner.available", { version: available.version })}
        </T>
        {available.security ? (
          <View testID="update-banner-security">
            <Badge tone="r" sm>
              {t("updates.security")}
            </Badge>
          </View>
        ) : null}
        {!status.canUpdate ? (
          <T step="12" tone="text2">
            {t("updates.banner.runInstaller")}
          </T>
        ) : null}
        {error ? (
          <T step="12" tone="text2" testID="update-banner-error">
            {error}
          </T>
        ) : null}
      </View>
      {available.notesUrl ? (
        <Btn
          testID="update-banner-notes"
          size="sm"
          variant="ghost"
          onPress={() => void Linking.openURL(available.notesUrl)}
        >
          {t("updates.whatsNew")}
        </Btn>
      ) : null}
      {/* Once scheduled, "Cancel schedule" takes the place of "Schedule for later" (UPD-REQ-38). */}
      {status.installsTonight === "scheduled" ? (
        <Btn
          testID="update-banner-cancel-schedule"
          size="sm"
          variant="sec"
          icon="x"
          disabled={busy}
          onPress={() =>
            void useUpdatesStore
              .getState()
              .cancelSchedule()
              .catch(() => {})
          }
        >
          {t("updates.cancelSchedule")}
        </Btn>
      ) : null}
      {status.canSchedule ? (
        <Btn
          testID="update-banner-schedule"
          size="sm"
          variant="sec"
          icon="moon"
          disabled={busy}
          onPress={() =>
            void useUpdatesStore
              .getState()
              .scheduleTonight()
              .catch(() => {})
          }
        >
          {t("updates.scheduleLater")}
        </Btn>
      ) : null}
      {status.canUpdate ? (
        <Btn
          testID="update-banner-update"
          size="sm"
          variant="primary"
          icon="arrow-circle-up"
          onPress={() => setConfirming(true)}
        >
          {t("updates.updateNow")}
        </Btn>
      ) : null}
      <IconBtn
        testID="update-banner-dismiss"
        icon="x"
        plain
        sm
        title={t("common.close")}
        onPress={() =>
          void useUpdatesStore
            .getState()
            .dismiss()
            .catch(() => {})
        }
      />
    </Strip>
  )
}

function Updating({ version, step }: { version: string; step: string }) {
  const { t } = useTranslation()
  return (
    <Strip tone="i" icon="arrows-clockwise" testID="update-banner-updating">
      <T step="sm" style={{ flex: 1 }}>
        {t("updates.banner.updating", { version })}
      </T>
      <T step="12" tone="text2" testID="update-banner-step">
        {t(`updates.step.${step}`, { defaultValue: step })}
      </T>
    </Strip>
  )
}

function Result() {
  const { t } = useTranslation()
  const update = useUpdatesStore((s) => s.status?.lastUpdate)
  if (!update) return null
  const ok = update.step === "done"
  return (
    <Strip
      tone={ok ? "g" : "r"}
      icon={ok ? "check-circle" : "warning-circle"}
      testID={ok ? "update-banner-done" : "update-banner-failed"}
    >
      <View style={{ flex: 1, minWidth: 200, gap: 1 }}>
        <T step="sm">
          {ok
            ? t("updates.banner.done", { version: update.version })
            : t("updates.banner.failed", { version: update.version })}
        </T>
        {!ok && update.message ? (
          <T step="12" tone="text2">
            {update.message}
          </T>
        ) : null}
        {!ok && update.log ? (
          <T step="12" tone="text3" selectable testID="update-banner-log">
            {t("updates.log", { path: update.log })}
          </T>
        ) : null}
      </View>
      <IconBtn
        testID="update-banner-ack"
        icon="x"
        plain
        sm
        title={t("common.close")}
        onPress={() =>
          void useUpdatesStore
            .getState()
            .ackResult()
            .catch(() => {})
        }
      />
    </Strip>
  )
}
