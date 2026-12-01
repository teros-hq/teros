import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { Badge, Btn, Chip, Page, PageHead } from "../../../components/ui/ds"
import { FullscreenLoader } from "../../../components/ui"
import { Note } from "../../../components/ui/ds"
import { AskIria } from "../askIria"
import { Active, Advanced, Choose, LabeledField, LocalAdvanced, LocalSteps, OnlineSteps } from "./memory/MemorySections"
import { fixtureFromLocation, MEMORY_FIXTURES } from "./memory/fixtures"
import { useMemoryController } from "./memory/useMemoryController"
import type { SetupPageProps } from "./types"

function statusOf(ctl: ReturnType<typeof useMemoryController>): { tone: "g" | "a" | "r" | "muted"; key: string } {
  const state = ctl.state!
  if (ctl.screen === "active") return { tone: state.check?.ok === false ? "r" : "g", key: state.check?.ok === false ? "statusTestFailed" : "statusActive" }
  if (ctl.failure) return { tone: "r", key: "statusTestFailed" }
  if (ctl.screen === "local") {
    if (state.ollama.state === "unreachable") return { tone: "r", key: "statusOllamaDown" }
    if (state.ollama.state === "ready" && state.ollama.hasModel) return { tone: "a", key: "statusReady" }
  }
  return { tone: "muted", key: "statusInactive" }
}

function MemoryPageBody({ onBack }: SetupPageProps) {
  const { t } = useTranslation()
  const [picked, setPicked] = useState<string | null>(() => fixtureFromLocation())
  const fixture = picked ? MEMORY_FIXTURES[picked] : null
  const ctl = useMemoryController(fixture)
  const [ollamaUrl, setOllamaUrl] = useState("")
  const [model, setModel] = useState("")
  const [qdrantUrl, setQdrantUrl] = useState("")
  const state = ctl.state

  useEffect(() => {
    if (!state) return
    setOllamaUrl(state.config?.service === "ollama" ? state.config.baseUrl : state.defaults.ollamaBaseUrl)
    setModel(state.config?.service === "ollama" ? state.config.model : state.defaults.ollamaModel)
    setQdrantUrl(state.config?.qdrantUrl ?? state.defaults.qdrantUrl)
  }, [state?.config?.baseUrl, state?.config?.model, state?.config?.qdrantUrl, state?.defaults.ollamaBaseUrl, state?.defaults.ollamaModel, state?.defaults.qdrantUrl])

  const demo = fixtureFromLocation() !== null || picked !== null
  const picker = demo ? (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 16 }} testID="memory-fixture-picker">
      {Object.keys(MEMORY_FIXTURES).map((name) => (
        <Chip key={name} on={picked === name} onPress={() => setPicked(name)} mono>
          {name}
        </Chip>
      ))}
    </View>
  ) : null

  if (!state) {
    return (
      <Page narrow>
        <Btn size="sm" variant="ghost" icon="arrow-left" style={{ marginLeft: -12 }} onPress={onBack} testID="setup-back">
          {t("setup.memory.back")}
        </Btn>
        {ctl.loadError ? (
          <Note tone="red" icon="warning-circle">
            {t("setup.loadFailed", { message: ctl.loadError })}
          </Note>
        ) : (
          <FullscreenLoader />
        )}
      </Page>
    )
  }

  const sub = ctl.screen === "local" || ctl.screen === "online"
  const status = statusOf(ctl)
  const title = ctl.screen === "local" ? t("setup.memory.localPage") : ctl.screen === "online" ? t("setup.memory.onlinePage") : t("setup.memory.title")
  const lead =
    ctl.screen === "local"
      ? t("setup.memory.localLead")
      : ctl.screen === "online"
        ? t("setup.memory.onlineLead")
        : ctl.screen === "active"
          ? t("setup.memory.leadActive")
          : t("setup.memory.lead")
  const other = ctl.screen === "local" ? "online" : "local"

  return (
    <Page narrow>
      {picker}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
        {sub ? (
          <>
            <Btn size="sm" variant="ghost" style={{ marginLeft: -12 }} onPress={onBack} testID="setup-back">
              {t("setup.memory.back")}
            </Btn>
            <Btn size="sm" variant="ghost" iconRight="caret-right" onPress={() => ctl.setScreen("choose")} testID="memory-crumb-memory">
              {t("setup.memory.crumb")}
            </Btn>
          </>
        ) : (
          <Btn size="sm" variant="ghost" icon="arrow-left" style={{ marginLeft: -12 }} onPress={onBack} testID="setup-back">
            {t("setup.memory.back")}
          </Btn>
        )}
      </View>
      <PageHead
        title={title}
        lead={lead}
        eyebrowRight={undefined}
        actions={
          <Badge tone={status.tone} dot>
            {t(`setup.memory.${status.key}`)}
          </Badge>
        }
      />
      <View style={{ gap: 16 }}>
        {sub ? (
          <View style={{ flexDirection: "row" }}>
            <Btn size="sm" variant="ghost" style={{ marginLeft: -12 }} testID="memory-switch" onPress={() => ctl.setScreen(other)}>
              {other === "online" ? t("setup.memory.switchOnline") : t("setup.memory.switchLocal")}
            </Btn>
          </View>
        ) : null}
        {ctl.screen === "choose" ? <Choose onLocal={() => ctl.setScreen("local")} onOnline={() => ctl.setScreen("online")} /> : null}
        {ctl.screen === "local" ? (
          <>
            <LocalSteps ctl={ctl} ollamaUrl={ollamaUrl} qdrantUrl={qdrantUrl} model={model} />
            <LocalAdvanced
              ollamaUrl={ollamaUrl}
              setOllamaUrl={setOllamaUrl}
              model={model}
              setModel={setModel}
              qdrantUrl={qdrantUrl}
              setQdrantUrl={setQdrantUrl}
              size={state.defaults.ollamaVectorSize}
            />
          </>
        ) : null}
        {ctl.screen === "online" ? (
          <>
            <OnlineSteps ctl={ctl} qdrantUrl={qdrantUrl} />
            <OnlineAdvanced qdrantUrl={qdrantUrl} setQdrantUrl={setQdrantUrl} />
          </>
        ) : null}
        {ctl.screen === "active" ? (
          <>
            <Active ctl={ctl} onChange={() => ctl.setScreen("choose")} />
            <LocalAdvanced
              ollamaUrl={ollamaUrl}
              setOllamaUrl={setOllamaUrl}
              model={model}
              setModel={setModel}
              qdrantUrl={qdrantUrl}
              setQdrantUrl={setQdrantUrl}
              size={state.config?.vectorSize ?? state.defaults.ollamaVectorSize}
            />
          </>
        ) : null}
        <AskIria
          topic="memory"
          questions={[
            { text: t("setup.memory.askQ1"), kind: "explain" },
            { text: t("setup.memory.askQ2"), kind: "act" },
            { text: t("setup.memory.askQ3"), kind: "explain" },
            ...(ctl.screen === "local" && state.ollama.state === "unreachable"
              ? [{ text: t("setup.memory.askWhyOllama"), kind: "act" as const }]
              : []),
          ]}
        />
      </View>
    </Page>
  )
}

function OnlineAdvanced({ qdrantUrl, setQdrantUrl }: { qdrantUrl: string; setQdrantUrl: (v: string) => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Advanced lead={t("setup.memory.advOnlineLead")} open={open} onToggle={() => setOpen((o) => !o)}>
      <LabeledQdrant value={qdrantUrl} onChange={setQdrantUrl} />
    </Advanced>
  )
}

function LabeledQdrant({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { t } = useTranslation()
  return <LabeledField label={t("setup.memory.fQdrant")} help={t("setup.memory.fQdrantHelp")} value={value} onChange={onChange} testID="memory-f-qdrant" />
}

export default function MemoryPage(props: SetupPageProps) {
  return (
    <View testID="setup-page-memory" style={{ flex: 1 }}>
      <MemoryPageBody {...props} />
    </View>
  )
}
