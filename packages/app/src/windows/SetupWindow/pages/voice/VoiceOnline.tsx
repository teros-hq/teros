import type { Requirement, SetupTestCode } from "@teros/shared"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { CredentialInput } from "../../../../components/apps/CredentialInput"
import { Btn, Card, Field, FieldHelp, FieldLabel, Note, OptionRow, T } from "../../../../components/ui/ds"
import { getTerosClient } from "../../../../services/terosClientSingleton"
import { useSetupStore } from "../../../../store/setupStore"
import { keyIsSet, savedService, serviceById, VOICE_ITEM_ID, VOICE_SERVICES, type VoiceServiceId } from "./voiceModel"

export type OnlineTest = { kind: "idle" } | { kind: "running" } | { kind: "failed"; code: SetupTestCode; detail: string }

export function VoiceOnline({
  item,
  initialService,
  initialTest,
  onActivated,
  onLocal,
}: {
  item: Requirement
  initialService?: VoiceServiceId
  initialTest?: OnlineTest
  onActivated: () => void
  onLocal: () => void
}) {
  const { t } = useTranslation()
  const setStatus = useSetupStore((s) => s.setStatus)
  const [id, setId] = useState<VoiceServiceId>(initialService ?? "openai")
  const svc = serviceById(id)
  const [key, setKey] = useState("")
  const [url, setUrl] = useState(svc.url)
  const [model, setModel] = useState(svc.model)
  const [adv, setAdv] = useState(false)
  const [test, setTest] = useState<OnlineTest>(initialTest ?? { kind: "idle" })
  const [detail, setDetail] = useState(false)
  const sameAsSaved = savedService(item) === id && keyIsSet(item)

  const pick = (next: VoiceServiceId) => {
    const s = serviceById(next)
    setId(next)
    setUrl(s.url)
    setModel(s.model)
    setKey("")
    setTest({ kind: "idle" })
  }

  const needsKey = svc.keyRequired && !key.trim() && !sameAsSaved
  const needsAddress = id === "server" && !url.trim()
  const reason = needsAddress ? t("setup.voice.online.needAddress") : needsKey ? t("setup.voice.online.needKey", { service: t(`setup.voice.service.${id}.title`) }) : undefined

  const activate = async () => {
    const values = { provider: svc.provider, baseUrl: url.trim(), model: model.trim(), apiKey: key.trim() }
    setTest({ kind: "running" })
    try {
      const out = await getTerosClient().setup.test(VOICE_ITEM_ID, values)
      if (!out.ok) {
        setTest({ kind: "failed", code: out.code ?? "other", detail: out.detail ?? out.message })
        return
      }
      setStatus(await getTerosClient().setup.save(VOICE_ITEM_ID, values))
      setTest({ kind: "idle" })
      onActivated()
    } catch (err: any) {
      setTest({ kind: "failed", code: "other", detail: err?.message ?? String(err) })
    }
  }

  const name = t(`setup.voice.service.${id}.title`)
  const failed = test.kind === "failed" ? test : null
  const errKind = failed ? failed.code : null
  const hostedOrServer = id === "server" ? "Server" : ""

  return (
    <View style={{ gap: 24 }}>
      <Card pad={24} style={{ gap: 12 }} testID="voice-online-service">
        <T step="xl">{t("setup.voice.online.step1")}</T>
        <View style={{ gap: 6 }}>
          {VOICE_SERVICES.map((s) => (
            <OptionRow
              key={s.id}
              testID={`voice-service-${s.id}`}
              on={s.id === id}
              title={t(`setup.voice.service.${s.id}.title`)}
              sub={t(`setup.voice.service.${s.id}.desc`)}
              onPress={() => pick(s.id)}
            />
          ))}
        </View>
      </Card>

      <Card pad={24} style={{ gap: 16 }} testID="voice-online-key">
        <T step="xl">{t("setup.voice.online.step2")}</T>
        {id === "server" ? (
          <>
            <View>
              <FieldLabel>{t("setup.voice.online.address")}</FieldLabel>
              <Field testID="voice-field-url" mono value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} placeholder="http://my-server:8000/v1" />
              <FieldHelp>{t("setup.voice.online.addressHelp")}</FieldHelp>
            </View>
            <View>
              <FieldLabel>{t("setup.voice.online.model")}</FieldLabel>
              <Field testID="voice-field-model" mono value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false} placeholder="Systran/faster-whisper-small" />
            </View>
          </>
        ) : null}
        <CredentialInput
          key={`${id}-${sameAsSaved}`}
          testID="voice-field-key"
          style={{ marginBottom: 0 }}
          field={{
            name: "apiKey",
            label: t("setup.voice.online.keyOf", { service: name }),
            type: "password",
            required: svc.keyRequired,
            placeholder: "••••••••••••",
            hint: t(`setup.voice.service.${id}.keyHint`),
            isSet: sameAsSaved,
          }}
          onChange={(v) => {
            setKey(v)
            setTest({ kind: "idle" })
          }}
        />
        {svc.preset ? (
          <Card nested pad={16} style={{ gap: 12 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <View style={{ flex: 1 }}>
                <T step="sm">{t("setup.voice.online.advanced")}</T>
                <T step="12" tone="text3">
                  {t("setup.voice.online.advancedBody", { service: name })}
                </T>
              </View>
              <Btn size="sm" variant="ghost" onPress={() => setAdv(!adv)}>
                {adv ? t("setup.voice.online.hide") : t("setup.voice.online.show")}
              </Btn>
            </View>
            {adv ? (
              <>
                <View>
                  <FieldLabel>{t("setup.voice.online.addressShort")}</FieldLabel>
                  <Field mono value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} />
                </View>
                <View>
                  <FieldLabel>{t("setup.voice.online.model")}</FieldLabel>
                  <Field mono value={model} onChangeText={setModel} autoCapitalize="none" autoCorrect={false} />
                </View>
              </>
            ) : null}
          </Card>
        ) : null}
      </Card>

      <Card pad={24} style={{ gap: 16 }} testID="voice-online-test">
        <T step="xl">{t("setup.voice.online.step3")}</T>
        {failed ? (
          <>
            <Note tone="red" icon="x-circle">
              {`${t(`setup.voice.error.${errKind}${errKind === "unreachable" ? hostedOrServer : ""}.title`, { service: name })}\n${t(`setup.voice.error.${errKind}${errKind === "unreachable" ? hostedOrServer : ""}.body`, { service: name })}`}
            </Note>
            <T step="sm" tone="text2">
              {t("setup.voice.error.stillOff")}
            </T>
            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Btn size="sm" variant="sec" icon="arrow-clockwise" testID="voice-retry" disabledReason={reason} onPress={activate}>
                {t("setup.voice.error.retry")}
              </Btn>
              <Btn size="sm" variant="ghost" onPress={() => setDetail(!detail)}>
                {detail ? t("setup.voice.error.hideDetail") : t("setup.voice.error.showDetail")}
              </Btn>
            </View>
            {detail ? (
              <T step="code" tone="text2" testID="voice-error-detail">
                {failed.detail}
              </T>
            ) : null}
          </>
        ) : (
          <>
            <T step="sm" tone="text2">
              {t("setup.voice.online.testBody")}
            </T>
            <View style={{ flexDirection: "row", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <Btn variant="primary" testID="voice-activate" loading={test.kind === "running"} disabledReason={reason} onPress={activate}>
                {t("setup.voice.online.testAndActivate")}
              </Btn>
              <Btn variant="ghost" onPress={onLocal}>
                {t("setup.voice.online.preferLocal")}
              </Btn>
            </View>
          </>
        )}
      </Card>
    </View>
  )
}
