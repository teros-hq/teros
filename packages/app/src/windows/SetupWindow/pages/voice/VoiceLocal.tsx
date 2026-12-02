import { formatSize, isLocalServiceBusy, type LocalServiceView, stepPercent } from "@teros/shared"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { localProblemText } from "../../../../components/setup/LocalServicePanel"
import { Btn, Card, Note, ProgressRow, T } from "../../../../components/ui/ds"
import { getTerosClient } from "../../../../services/terosClientSingleton"
import { Facts } from "./VoiceParts"
import { VOICE_ITEM_ID, VOICE_VARIANT } from "./voiceModel"

export function VoiceLocal({
  view: initial,
  reason,
  onChanged,
  onOnline,
  pollMs = 1000,
}: {
  view?: LocalServiceView
  reason?: string
  onChanged: () => void
  onOnline: () => void
  pollMs?: number
}) {
  const { t } = useTranslation()
  const [view, setView] = useState(initial)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const wasBusy = useRef(!!initial && isLocalServiceBusy(initial.status))
  const changed = useRef(onChanged)
  changed.current = onChanged

  useEffect(() => setView(initial), [initial])

  const busy = !!view && isLocalServiceBusy(view.status)
  useEffect(() => {
    if (!busy || pollMs <= 0) {
      if (!busy && wasBusy.current) {
        wasBusy.current = false
        changed.current()
      }
      return
    }
    wasBusy.current = true
    const timer = setInterval(async () => {
      try {
        setView(await getTerosClient().setup.localStatus(VOICE_ITEM_ID))
      } catch {}
    }, pollMs)
    return () => clearInterval(timer)
  }, [busy, pollMs])

  const run = async (action: () => Promise<LocalServiceView>) => {
    setWorking(true)
    setError(null)
    try {
      setView(await action())
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setWorking(false)
    }
  }

  const small = view?.offer.variants.find((v) => v.id === VOICE_VARIANT)
  const status = view?.status
  const problem = status?.problem
  const steps = status?.steps ?? []
  const totalBytes = steps.reduce((n, s) => n + (s.totalBytes ?? 0), 0)
  const doneBytes = steps.reduce((n, s) => n + (s.state === "done" ? (s.totalBytes ?? 0) : (s.doneBytes ?? 0)), 0)
  const current = steps.find((s) => s.state === "running") ?? steps.find((s) => s.state === "failed") ?? steps[0]
  const showProgress = busy || (status?.phase === "failed" && !!status.variant)

  if (showProgress && status) {
    return (
      <Card pad={24} style={{ gap: 16 }} testID="voice-local-progress">
        <T step="xl">{t("setup.voice.local.installing")}</T>
        <ProgressRow
          label={t(`setup.voice.local.step.${current?.id ?? "image"}`)}
          state={busy ? "running" : "failed"}
          amount={totalBytes ? t("setup.voice.local.amount", { done: formatSize(doneBytes), total: formatSize(totalBytes) }) : undefined}
          percent={totalBytes ? Math.floor((doneBytes / totalBytes) * 100) : (stepPercent(current ?? {}) ?? null)}
        />
        {busy ? (
          <>
            <T step="sm" tone="text2">
              {t("setup.voice.local.wait")}
            </T>
            <View style={{ alignSelf: "flex-start" }}>
              <Btn size="sm" variant="ghost" loading={working} onPress={() => run(() => getTerosClient().setup.localCancel(VOICE_ITEM_ID))}>
                {t("setup.voice.local.cancel")}
              </Btn>
            </View>
          </>
        ) : (
          <>
            {problem ? (
              <Note tone="red" icon="warning-circle">
                {localProblemText(t, "whisper", problem)}
              </Note>
            ) : null}
            <View style={{ alignSelf: "flex-start" }}>
              <Btn size="sm" variant="sec" icon="arrow-clockwise" loading={working} onPress={() => run(() => getTerosClient().setup.localInstall(VOICE_ITEM_ID, VOICE_VARIANT))}>
                {t("setup.voice.local.retry")}
              </Btn>
            </View>
          </>
        )}
      </Card>
    )
  }

  const offerProblem = view?.offer.problem ?? small?.problem
  const blocked = reason ?? (offerProblem ? localProblemText(t, "whisper", offerProblem) : undefined)
  return (
    <View style={{ gap: 16 }}>
      <Card pad={24} style={{ gap: 16 }} testID="voice-local-install">
        <T step="xl">{t("setup.voice.local.installTitle")}</T>
        <T step="sm" tone="text2">
          {t("setup.voice.local.installBody")}
        </T>
        <Facts
          rows={[
            { label: t("setup.voice.local.disk"), icon: "hard-drives", value: formatSize(small?.diskBytes ?? 2_700_000_000) },
            { label: t("setup.voice.local.memory"), icon: "cpu", value: t("setup.voice.local.about", { size: formatSize(small?.memoryBytes ?? 700_000_000) }) },
            { label: t("setup.voice.local.model"), value: t("setup.voice.local.modelName") },
          ]}
        />
        {error ? (
          <Note tone="red" icon="warning-circle">
            {error}
          </Note>
        ) : null}
        <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <Btn
            variant="primary"
            icon="download-simple"
            testID="voice-local-start"
            loading={working}
            disabledReason={blocked}
            onPress={() => run(() => getTerosClient().setup.localInstall(VOICE_ITEM_ID, VOICE_VARIANT))}
          >
            {t("setup.voice.local.install")}
          </Btn>
          <Btn variant="ghost" onPress={onOnline}>
            {t("setup.voice.local.preferOnline")}
          </Btn>
        </View>
      </Card>
    </View>
  )
}
