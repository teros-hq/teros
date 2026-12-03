import type { Requirement, SetupStatus } from "@teros/shared"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { type ScrollView, View } from "react-native"
import { Avatar } from "../../../components/Avatar"
import { colors as semantic } from "../../../components/mca/primitives/colors"
import { useColors } from "../../../components/mca/primitives/useColors"
import { requirementReason, requirementTitle } from "../../../components/setup/requirementText"
import { Btn, Card, LGroup, Page, PageHead, Ph, SectionLabel, Stats, T, usePagePadding } from "../../../components/ui/ds"
import { DesktopUpdateSwitch } from "../../../components/updates/DesktopUpdateBanner"
import { updatesBadge, useUpdatesStore } from "../../../components/updates/updatesStore"
import { getDesktopUpdates } from "../../../services/desktopBridge"
import type { TelemetryStatus } from "../../../services/SetupApi"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { useNavbarStore } from "../../../store/navbarStore"
import { useTilingStore } from "../../../store/tilingStore"
import { openIriaChat } from "../askIria"
import { SetupRowBody } from "../SetupRowBody"
import { SetupCounter, type SetupCounterLine, SetupRow, type SetupStatusWord, StatusPill, statusWordOf } from "../ui"
import type { SetupPageId } from "./types"

type SectionKey = "required" | "recommended" | "team" | "system"

type Item = { id: string; key: "model" | "memory" | "voice" | "mail"; icon: string; page: SetupPageId | "providers" }

const SECTIONS: Record<"required" | "recommended" | "team", Item[]> = {
  required: [{ id: "model.default", key: "model", icon: "sparkle", page: "providers" }],
  recommended: [
    { id: "memory", key: "memory", icon: "brain", page: "memory" },
    { id: "voice.notes", key: "voice", icon: "microphone", page: "voice" },
  ],
  team: [{ id: "email", key: "mail", icon: "envelope-simple", page: "mail" }],
}

function useTelemetry() {
  const [state, setState] = useState<TelemetryStatus | null | "failed">(null)
  useEffect(() => {
    let live = true
    getTerosClient()
      .setup.telemetry()
      .then((s) => live && setState(s))
      .catch(() => live && setState("failed"))
    return () => {
      live = false
    }
  }, [])
  return state
}

function useIriaFace() {
  const agents = useNavbarStore((s) => s.agents)
  return agents.find((a) => a.coreId === "iria" || /^iria\b/i.test(a.name))?.avatarUrl ?? null
}

export type SummaryPageProps = {
  status: SetupStatus
  focus?: string | null
  onNavigate: (page: SetupPageId, params?: Record<string, string>) => void
  onRefresh: () => void
}

export default function SummaryPage({ status, focus, onNavigate, onRefresh }: SummaryPageProps) {
  const { t } = useTranslation()
  const c = useColors()
  const openWindow = useTilingStore((s) => s.openWindow)
  const telemetry = useTelemetry()
  const updates = useUpdatesStore((s) => s.status)
  useEffect(() => {
    if (status.isAdmin && status.edition !== "cloud") void useUpdatesStore.getState().refresh()
  }, [status.isAdmin, status.edition])
  const updatesState = updatesBadge(updates)
  const updatesWord: SetupStatusWord = !updatesState
    ? "off"
    : updatesState.key === "checkOff"
      ? "off"
      : updatesState.key === "upToDate" || updatesState.key === "notChecked"
        ? "working"
        : "active"
  const updatesNow = updates?.available
    ? t("updates.summary.nowAvailable", { version: updates.available.version })
    : updates?.runningVersion && !updates.lastCheckAt
      ? t("updates.summary.nowNotChecked", { version: updates.runningVersion })
      : updates?.runningVersion
        ? t("updates.summary.nowUpToDate", { version: updates.runningVersion })
      : t("updates.summary.nowUnknown")
  const iriaFace = useIriaFace()
  const scrollRef = useRef<ScrollView>(null)
  const compact = usePagePadding().h <= 16
  const [width, setWidth] = useState(0)
  const stacked = compact || (width > 0 && width < 600)
  const offsets = useRef<Partial<Record<SectionKey, number>>>({})

  const byId = new Map(status.requirements.map((r) => [r.id, r]))
  const get = (id: string) => byId.get(id)
  const model = get("model.default")
  const runtime = get("apps.runtime")
  const modelReady = model?.state === "ready"
  const runtimeBroken = runtime?.state === "broken"

  const go = (item: Item) => (item.page === "providers" ? openWindow("providers", {}, false) : onNavigate(item.page))
  const scrollTo = (key: SectionKey) => {
    const y = offsets.current[key]
    if (y != null) scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true })
  }
  const remember = (key: SectionKey) => (e: { nativeEvent: { layout: { y: number } } }) => {
    offsets.current[key] = e.nativeEvent.layout.y
  }

  const name = (item: Item) => t(`setup.summary.rows.${item.key}.title`)

  const counter = (key: "required" | "recommended" | "team") => {
    const items = SECTIONS[key]
    const words = items.map((i) => statusWordOf(get(i.id)))
    const pending = words.filter((w) => w === "off" || w === "broken").length
    const broken = words.some((w) => w === "broken")
    const unit =
      pending === 0
        ? t("setup.summary.counters.none")
        : broken
          ? t(pending === 1 ? "setup.summary.counters.brokenOne" : "setup.summary.counters.brokenOther")
          : t(pending === 1 ? "setup.summary.counters.offOne" : "setup.summary.counters.offOther")
    const lines: SetupCounterLine[] =
      pending === 0
        ? [{ status: "active", text: t("setup.summary.counters.allReady") }]
        : items
            .map((i, n) => ({ item: i, word: words[n] }))
            .filter((x) => x.word !== "active")
            .map((x) => ({
              status: x.word,
              text: t(x.word === "broken" ? "setup.summary.counters.lineBroken" : "setup.summary.counters.lineOff", {
                name: name(x.item),
              }),
            }))
    return (
      <SetupCounter
        key={key}
        testID={`setup-counter-${key}`}
        label={t(`setup.summary.counters.${key}`)}
        count={pending}
        unit={unit}
        segments={words}
        lines={lines}
        onPress={() => scrollTo(key)}
        labelLines={stacked ? 1 : 2}
      />
    )
  }

  const nowOf = (item: Item, r: Requirement | undefined): { text?: string; broken?: boolean } => {
    const word = statusWordOf(r)
    if (word === "broken") return { text: requirementReason(t, r!) ?? undefined, broken: true }
    if (item.key === "model") {
      if (word !== "active") return { text: t("setup.summary.rows.model.nowOff") }
      const [provider, modelName] = (r?.detail ?? get("model.background")?.detail ?? "").split(" · ")
      if (provider && modelName) return { text: t("setup.summary.rows.model.nowModel", { provider, model: modelName }) }
      if (provider) return { text: t("setup.summary.rows.model.nowProvider", { provider }) }
      return {}
    }
    if (word === "active") return r?.detail ? { text: t(`setup.summary.rows.${item.key}.nowOn`, { detail: r.detail }) } : {}
    return { text: t(`setup.summary.rows.${item.key}.nowOff`) }
  }

  const actionOf = (item: Item, word: SetupStatusWord) => {
    if (item.key === "model")
      return {
        label: t(word === "active" ? "setup.summary.actions.openProviders" : "setup.summary.actions.connectModel"),
        variant: word === "active" ? ("sec" as const) : ("primary" as const),
        onPress: () => go(item),
      }
    if (word === "active") return { label: t("setup.summary.actions.details"), variant: "sec" as const, onPress: () => go(item) }
    if (word === "broken") return { label: t("setup.summary.actions.review"), onPress: () => go(item) }
    return {
      label: t(item.key === "mail" ? "setup.summary.actions.configure" : "setup.summary.actions.activate"),
      onPress: () => go(item),
    }
  }

  const row = (item: Item) => {
    const r = get(item.id)
    const word = statusWordOf(r)
    const now = nowOf(item, r)
    return (
      <SetupRow
        key={item.id}
        testID={`setup-row-${item.id}`}
        icon={item.icon}
        title={name(item)}
        status={word}
        description={t(`setup.summary.rows.${item.key}.description`)}
        now={now.text}
        nowTone={now.broken ? "broken" : "neutral"}
        action={actionOf(item, word)}
        onPress={() => go(item)}
      />
    )
  }

  const hero = !modelReady ? "noModel" : runtimeBroken ? "appsBroken" : "ready"
  const heroWord: SetupStatusWord = hero === "ready" ? "working" : hero === "noModel" ? "off" : "broken"
  const heroTint = hero === "ready" ? c.tint.g : hero === "noModel" ? c.tint.i : c.tint.r
  const heroIcon = hero === "ready" ? "check" : hero === "noModel" ? "plug" : "warning"

  const privacyWord: SetupStatusWord =
    telemetry === "failed" ? "broken" : telemetry?.enabled ? "working" : "off"

  return (
    <Page narrow scrollRef={scrollRef}>
      <View style={{ gap: 24 }} testID="setup-page-summary" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        <PageHead title={t("setup.title")} style={{ marginBottom: 0 }} />

        <Card xl pad={compact ? 8 : 24} bg={c.bgSheet} style={{ gap: 20 }} testID="setup-hero">
          <Card pad={compact ? 20 : 32} style={{ flexDirection: "row", alignItems: "center", gap: compact ? 16 : 24, flexWrap: "wrap" }}>
            <View
              style={{
                width: compact ? 56 : 72,
                height: compact ? 56 : 72,
                borderRadius: compact ? 28 : 36,
                backgroundColor: heroTint.bg,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Ph name={heroIcon} size={compact ? 28 : 36} color={hero === "ready" ? semantic.green : hero === "noModel" ? c.accent : semantic.red} />
            </View>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 280, gap: 10 }}>
              <StatusPill
                status={heroWord}
                label={hero === "ready" ? undefined : t(`setup.summary.hero.${hero}.pill`)}
                testID="setup-hero-status"
              />
              <T step="xl" testID="setup-hero-title">
                {t(`setup.summary.hero.${hero}.title`)}
              </T>
              <T step="base" tone="text2">
                {t(`setup.summary.hero.${hero}.lead`)}
              </T>
              {hero === "noModel" ? (
                <Btn variant="primary" size="md" icon="plug" style={{ alignSelf: "flex-start" }} onPress={() => go(SECTIONS.required[0])}>
                  {t("setup.summary.actions.connectModel")}
                </Btn>
              ) : null}
            </View>
          </Card>
          <Stats cols={stacked ? 1 : 3}>{(["required", "recommended", "team"] as const).map(counter)}</Stats>
        </Card>

        <Card
          pad={compact ? 20 : 24}
          bg={semantic.purple300}
          testID="setup-iria"
          style={{ flexDirection: "row", alignItems: "center", gap: 20, flexWrap: "wrap" }}
        >
          <Avatar name="Iria" imageUrl={iriaFace} size={48} isAgent />
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 260, gap: 4 }}>
            <T step="lg" color="#FFFFFF">
              {t("setup.summary.iria.title")}
            </T>
            <T step="sm" color={semantic.purple100}>
              {t("setup.summary.iria.lead")}
            </T>
          </View>
          <Btn variant="mint" size="lg" icon="sparkle" testID="setup-iria-action" onPress={() => openIriaChat(t("setup.summary.iria.question"), "general")}>
            {t("setup.summary.iria.action")}
          </Btn>
        </Card>

        <View onLayout={remember("required")} testID="setup-section-required">
          <SectionLabel label={t("setup.summary.sections.required.title")} />
          <T step="sm" tone="text2" style={{ marginTop: -8, marginBottom: 12 }}>
            {t("setup.summary.sections.required.lead")}
          </T>
          <LGroup>{SECTIONS.required.map(row)}</LGroup>
        </View>

        <View onLayout={remember("recommended")} testID="setup-section-recommended">
          <SectionLabel label={t("setup.summary.sections.recommended.title")} />
          <T step="sm" tone="text2" style={{ marginTop: -8, marginBottom: 12 }}>
            {t("setup.summary.sections.recommended.lead")}
          </T>
          <LGroup>{SECTIONS.recommended.map(row)}</LGroup>
        </View>

        <View onLayout={remember("team")} testID="setup-section-team">
          <SectionLabel label={t("setup.summary.sections.team.title")} />
          <T step="sm" tone="text2" style={{ marginTop: -8, marginBottom: 12 }}>
            {t("setup.summary.sections.team.lead")}
          </T>
          <LGroup>{SECTIONS.team.map(row)}</LGroup>
        </View>

        {getDesktopUpdates() ? (
          <View testID="setup-section-desktop">
            <SectionLabel label={t("updates.desktop.section")} />
            <LGroup>
              <View style={{ padding: 16 }}>
                <DesktopUpdateSwitch />
              </View>
            </LGroup>
          </View>
        ) : null}

        {status.isAdmin && status.edition !== "cloud" ? (
          <View testID="setup-section-updates">
            <SectionLabel label={t("updates.summary.section")} />
            <SetupRow
              quiet
              testID="setup-row-updates"
              icon="arrow-circle-up"
              title={t("updates.summary.title")}
              status={updatesWord}
              description={t("updates.summary.description")}
              now={updatesNow}
              action={{ label: t("setup.summary.actions.details"), variant: "sec", onPress: () => onNavigate("updates") }}
              onPress={() => onNavigate("updates")}
            />
          </View>
        ) : null}

        {status.isAdmin && status.edition !== "cloud" ? (
          <View testID="setup-section-privacy">
            <SectionLabel label={t("setup.summary.sections.privacy.title")} />
            <SetupRow
              quiet
              testID="setup-row-privacy"
              icon="shield-check"
              title={t("setup.summary.rows.privacy.title")}
              status={privacyWord}
              description={t("setup.summary.rows.privacy.description")}
              now={t(
                telemetry === "failed"
                  ? "setup.summary.rows.privacy.nowUnknown"
                  : telemetry?.enabled
                    ? "setup.summary.rows.privacy.nowOn"
                    : "setup.summary.rows.privacy.nowOff",
              )}
              action={{ label: t("setup.summary.actions.details"), variant: "sec", onPress: () => onNavigate("privacy") }}
              onPress={() => onNavigate("privacy")}
            />
          </View>
        ) : null}

        {runtime ? (
          <View onLayout={remember("system")} testID="setup-section-system">
            <SectionLabel label={t("setup.summary.sections.system.title")} />
            <T step="sm" tone="text2" style={{ marginTop: -8, marginBottom: 12 }}>
              {t(runtimeBroken ? "setup.summary.sections.system.leadBroken" : "setup.summary.sections.system.lead")}
            </T>
            <SetupRow
              quiet
              testID="setup-row-apps.runtime"
              icon="cube"
              title={t("setup.summary.rows.runtime.title")}
              status={statusWordOf(runtime, "working")}
              description={t("setup.summary.rows.runtime.description")}
              now={runtime.state === "ready" ? undefined : requirementReason(t, runtime) ?? undefined}
              nowTone="broken"
              action={{
                label: t(runtime.state === "ready" ? "setup.summary.actions.details" : "setup.summary.actions.review"),
                variant: runtime.state === "ready" ? "sec" : "primary",
                onPress: () => onNavigate("runtime"),
              }}
              onPress={() => onNavigate("runtime")}
            />
          </View>
        ) : null}
      </View>
    </Page>
  )
}
