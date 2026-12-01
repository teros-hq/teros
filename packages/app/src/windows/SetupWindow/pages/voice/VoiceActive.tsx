import { formatSize, type Requirement } from "@teros/shared"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { Badge, Btn, Card, Note, T } from "../../../../components/ui/ds"
import { getTerosClient } from "../../../../services/terosClientSingleton"
import { useSetupStore } from "../../../../store/setupStore"
import { Facts } from "./VoiceParts"
import { fieldValue, serviceById, savedService, VOICE_ITEM_ID, type VoiceServiceId } from "./voiceModel"

type Check = { kind: "running" } | { kind: "ok" } | { kind: "failed"; message: string }

function CheckBadge({ check }: { check: Check }) {
  const { t } = useTranslation()
  if (check.kind === "running") return <Badge tone="i" pill lg dot>{t("setup.voice.active.checking")}</Badge>
  if (check.kind === "ok") return <Badge tone="g" hi pill lg dot>{t("setup.voice.active.checkOk")}</Badge>
  return <Badge tone="r" hi pill lg dot>{t("setup.voice.active.checkFailed")}</Badge>
}

export function VoiceLocalActive({
  item,
  readOnly,
  onOnline,
  onRemoved,
}: {
  item: Requirement
  readOnly: boolean
  onOnline: () => void
  onRemoved: () => void
}) {
  const { t } = useTranslation()
  const status = item.local!.status
  const [confirm, setConfirm] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const check: Check = status.phase === "failed" ? { kind: "failed", message: "" } : { kind: "ok" }

  const remove = async () => {
    setWorking(true)
    setError(null)
    try {
      await getTerosClient().setup.localRemove(VOICE_ITEM_ID)
      onRemoved()
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setWorking(false)
    }
  }

  return (
    <View style={{ gap: 24 }}>
      <Note tone="green" icon="check-circle">
        {`${t("setup.voice.active.localOk")}\n${t("setup.voice.active.ready")}`}
      </Note>
      <Card pad={24} style={{ gap: 16 }}>
        <T step="xs" tone="text2">
          {t("setup.voice.active.configured")}
        </T>
        <Facts
          rows={[
            { label: t("setup.voice.active.where"), icon: "desktop", value: t("setup.voice.active.whereLocal", { variant: status.variant ?? "small" }) },
            { label: t("setup.voice.active.memory"), value: status.memoryBytes ? formatSize(status.memoryBytes) : t("setup.voice.active.idle") },
            { label: t("setup.voice.active.disk"), value: formatSize(status.diskBytes) },
            { label: t("setup.voice.active.lastCheck"), value: <CheckBadge check={check} /> },
          ]}
        />
        {readOnly ? null : confirm ? (
          <Note
            tone="amber"
            icon="trash"
            action={
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Btn size="sm" variant="ghost" onPress={() => setConfirm(false)}>
                  {t("setup.voice.active.keep")}
                </Btn>
                <Btn size="sm" variant="danger" loading={working} testID="voice-local-remove-confirm" onPress={remove}>
                  {t("setup.voice.active.removeYes")}
                </Btn>
              </View>
            }
          >
            {t("setup.voice.active.removeConfirm", { size: formatSize(status.diskBytes) })}
          </Note>
        ) : (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Btn size="sm" variant="sec" onPress={onOnline}>
                {t("setup.voice.active.toOnline")}
              </Btn>
              <Btn size="sm" variant="sec" icon="trash" testID="voice-local-remove" onPress={() => setConfirm(true)}>
                {t("setup.voice.active.removeWhisper")}
              </Btn>
            </View>
            <T step="12" tone="text3">
              {t("setup.voice.active.removeInfo", { size: formatSize(status.diskBytes) })}
            </T>
          </View>
        )}
        {error ? (
          <Note tone="red" icon="warning-circle">
            {error}
          </Note>
        ) : null}
      </Card>
    </View>
  )
}

export function VoiceOnlineActive({
  item,
  readOnly,
  initialCheck,
  onChangeKey,
  onChangeService,
}: {
  item: Requirement
  readOnly: boolean
  initialCheck?: Check
  onChangeKey: () => void
  onChangeService: () => void
}) {
  const { t } = useTranslation()
  const setStatus = useSetupStore((s) => s.setStatus)
  const [check, setCheck] = useState<Check>(initialCheck ?? { kind: "running" })
  const [confirm, setConfirm] = useState(false)
  const [working, setWorking] = useState(false)
  const id: VoiceServiceId = savedService(item) ?? "openai"
  const svc = serviceById(id)
  const model = fieldValue(item, "model") || svc.model

  const run = async () => {
    setCheck({ kind: "running" })
    try {
      const out = await getTerosClient().setup.test(VOICE_ITEM_ID, {
        provider: fieldValue(item, "provider") || "whisper",
        baseUrl: fieldValue(item, "baseUrl"),
        model: fieldValue(item, "model"),
      })
      setCheck(out.ok ? { kind: "ok" } : { kind: "failed", message: out.detail ?? out.message })
    } catch (err: any) {
      setCheck({ kind: "failed", message: err?.message ?? String(err) })
    }
  }

  useEffect(() => {
    if (!initialCheck && !readOnly) void run()
    if (!initialCheck && readOnly) setCheck({ kind: "ok" })
  }, [])

  const clear = async () => {
    setWorking(true)
    try {
      setStatus(await getTerosClient().setup.clear(VOICE_ITEM_ID))
    } finally {
      setWorking(false)
    }
  }

  return (
    <View style={{ gap: 24 }}>
      <Note tone="green" icon="check-circle">
        {`${t("setup.voice.active.onlineOk")}\n${t("setup.voice.active.ready")}`}
      </Note>
      <Card pad={24} style={{ gap: 16 }}>
        <T step="xs" tone="text2">
          {t("setup.voice.active.configured")}
        </T>
        <Facts
          rows={[
            { label: t("setup.voice.active.where"), icon: "cloud", value: t(`setup.voice.service.${id}.title`) },
            ...(model ? [{ label: t("setup.voice.active.model"), value: model }] : []),
            { label: t("setup.voice.active.key"), icon: "check", value: t("setup.voice.active.saved") },
            { label: t("setup.voice.active.lastCheck"), value: <CheckBadge check={check} /> },
          ]}
        />
        {check.kind === "failed" ? (
          <Note tone="red" icon="warning-circle" action={<Btn size="sm" variant="sec" onPress={run}>{t("setup.voice.error.retry")}</Btn>}>
            {check.message || t("setup.voice.error.other.title")}
          </Note>
        ) : null}
        {readOnly ? (
          <Note tone="neutral" icon="file-lock">
            {t("setup.voice.fileWins")}
          </Note>
        ) : confirm ? (
          <Note
            tone="amber"
            icon="trash"
            action={
              <View style={{ flexDirection: "row", gap: 6 }}>
                <Btn size="sm" variant="ghost" onPress={() => setConfirm(false)}>
                  {t("setup.voice.active.keep")}
                </Btn>
                <Btn size="sm" variant="danger" loading={working} onPress={clear}>
                  {t("setup.voice.active.removeYes")}
                </Btn>
              </View>
            }
          >
            {t("setup.voice.active.removeKeyConfirm")}
          </Note>
        ) : (
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Btn size="sm" variant="sec" onPress={onChangeKey}>
              {t("setup.voice.active.changeKey")}
            </Btn>
            <Btn size="sm" variant="sec" onPress={onChangeService}>
              {t("setup.voice.active.changeService")}
            </Btn>
            <Btn size="sm" variant="sec" icon="trash" onPress={() => setConfirm(true)}>
              {t("setup.voice.active.removeKey")}
            </Btn>
          </View>
        )}
      </Card>
    </View>
  )
}
