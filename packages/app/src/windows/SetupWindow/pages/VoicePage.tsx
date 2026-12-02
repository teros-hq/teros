import type { Requirement } from "@teros/shared"
import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { localProblemText } from "../../../components/setup/LocalServicePanel"
import { FullscreenLoader } from "../../../components/ui"
import { Note, Page } from "../../../components/ui/ds"
import { useSetupStore } from "../../../store/setupStore"
import { AskIria } from "../askIria"
import type { SetupPageProps } from "./types"
import { VoiceLocalActive, VoiceOnlineActive } from "./voice/VoiceActive"
import { VoiceChoose } from "./voice/VoiceChoose"
import { VoiceLocal } from "./voice/VoiceLocal"
import { VoiceOnline } from "./voice/VoiceOnline"
import { VoiceHead } from "./voice/VoiceParts"
import { savedService, VOICE_ITEM_ID, voiceStage, type VoiceServiceId } from "./voice/voiceModel"
import { voiceFixture } from "./voice/voiceFixtures"

type View_ = "choose" | "local" | "online" | null

function fixtureName(): string | null {
  try {
    const search = (globalThis as any).location?.search
    const fromUrl = search ? new URLSearchParams(search).get("setupState") : null
    return fromUrl ?? (globalThis as any).localStorage?.getItem("setupState") ?? null
  } catch {
    return null
  }
}

export default function VoicePage({ onBack }: SetupPageProps) {
  const { t } = useTranslation()
  const status = useSetupStore((s) => s.status)
  const refresh = useSetupStore((s) => s.refresh)
  const fixture = useMemo(() => voiceFixture(fixtureName() ?? ""), [])
  const [view, setView] = useState<View_>(fixture?.view ?? null)
  const [service, setService] = useState<VoiceServiceId | undefined>(fixture?.service)

  useEffect(() => {
    if (!fixture) void refresh()
  }, [fixture, refresh])

  const item: Requirement | undefined = fixture?.item ?? status?.requirements.find((r) => r.id === VOICE_ITEM_ID)

  if (!fixture && !status) return <FullscreenLoader />
  if (!item || (!fixture && (!status?.isAdmin || status.edition === "cloud"))) {
    return (
      <Page narrow>
        <VoiceHead title={t("setup.voice.title")} lead={t("setup.voice.lead")} badge={t("setup.voice.status.off")} tone="i" back={t("setup.voice.back")} onBack={onBack} />
        <View style={{ marginTop: 24 }}>
          <Note tone="neutral" icon="lock">
            {t("setup.voice.adminOnly")}
          </Note>
        </View>
      </Page>
    )
  }

  const readOnly = !item.editable
  const stage = view === null ? voiceStage(item) : null
  const done = () => {
    setView(null)
    if (!fixture) void refresh()
  }
  const toOnline = (id?: VoiceServiceId) => {
    setService(id)
    setView("online")
  }
  const local = item.local
  const localReason = !local
    ? t("setup.voice.local.unavailable")
    : local.offer.problem
      ? localProblemText(t, "whisper", local.offer.problem)
      : undefined

  const mode = view ?? (stage === "choose" ? "choose" : stage)
  const failed = !!fixture?.test && mode === "online"

  const head =
    mode === "choose"
      ? { title: t("setup.voice.title"), lead: t("setup.voice.lead"), badge: t("setup.voice.status.off"), tone: "i" as const, back: onBack }
      : mode === "local"
        ? { title: t("setup.voice.titleLocal"), lead: t("setup.voice.local.lead"), badge: item.local?.status.phase === "installing" ? t("setup.voice.status.installing") : t("setup.voice.status.off"), tone: "i" as const, back: () => setView("choose") }
        : mode === "online"
          ? { title: t("setup.voice.titleOnline"), lead: t("setup.voice.online.lead"), badge: failed ? t("setup.voice.status.failed") : t("setup.voice.status.off"), tone: failed ? ("r" as const) : ("i" as const), back: () => setView("choose") }
          : { title: t("setup.voice.title"), lead: t("setup.voice.activeLead"), badge: t("setup.voice.status.active"), tone: "g" as const, back: onBack }

  const questions =
    mode === "choose"
      ? [
          { text: t("setup.voice.ask.canMachine"), kind: "explain" as const },
          { text: t("setup.voice.ask.installLocal"), kind: "act" as const },
          { text: t("setup.voice.ask.chooseOnline"), kind: "guide" as const },
        ]
      : mode === "local" || mode === "localActive"
        ? [
            { text: t("setup.voice.ask.canMachine"), kind: "explain" as const },
            { text: mode === "local" ? t("setup.voice.ask.installLocal") : t("setup.voice.ask.removeLocal"), kind: "act" as const },
          ]
        : [
            { text: t("setup.voice.ask.whichOnline"), kind: "explain" as const },
            { text: t("setup.voice.ask.getKey"), kind: "guide" as const },
          ]

  return (
    <Page narrow>
      <View style={{ gap: 24 }} testID={`voice-page-${mode}`}>
        <VoiceHead title={head.title} lead={head.lead} badge={head.badge} tone={head.tone} back={t("setup.voice.back")} onBack={head.back} />
        {mode === "choose" ? (
          <VoiceChoose
            diskBytes={item.local?.offer.variants[0]?.diskBytes}
            localReason={localReason}
            onLocal={() => setView("local")}
            onOnline={() => toOnline()}
          />
        ) : null}
        {mode === "local" ? <VoiceLocal pollMs={fixture ? 0 : undefined} view={item.local} reason={!local ? localReason : undefined} onChanged={done} onOnline={() => toOnline()} /> : null}
        {mode === "online" ? (
          <VoiceOnline
            item={item}
            initialService={service}
            initialTest={fixture?.test}
            onActivated={done}
            onLocal={() => setView("local")}
          />
        ) : null}
        {mode === "localActive" ? <VoiceLocalActive item={item} readOnly={readOnly} onOnline={() => toOnline()} onRemoved={done} /> : null}
        {mode === "onlineActive" ? (
          <VoiceOnlineActive
            item={item}
            readOnly={readOnly}
            initialCheck={fixture?.check ? { kind: "ok" } : undefined}
            onChangeKey={() => toOnline(savedService(item) ?? undefined)}
            onChangeService={() => setView("choose")}
          />
        ) : null}
        <AskIria topic="voice" questions={questions} />
      </View>
    </Page>
  )
}
