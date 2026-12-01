import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import type { TFunction } from "i18next"
import { parsePermissionMarker } from "../../../lib/permission-marker"
import { useSetupStore } from "../../../store/setupStore"
import { resolveIria } from "../../../windows/SetupWindow/askIria/openIriaChat"
import { Btn, Card, LGroup, LRow, Ph, T } from "../../ui/ds"
import { useTilingStore } from "../../../store/tilingStore"
import { useColors } from "../primitives/useColors"
import { CallChip } from "../primitives/CallChip"
import { usePermissionControls } from "../primitives/PermissionControlsContext"
import type { McaStatusType } from "../primitives/colors"
import { getShortToolName, parseOutput } from "../primitives"
import type { ToolCallRendererProps } from "../types"
import { withPermissionSupport } from "../withPermissionSupport"

type StepState = "done" | "failed" | "running" | "pending"
type Step = { id: string; state: StepState; detail?: string }
type AssistOutput = { steps?: Step[]; done?: boolean; ok?: boolean }

export const SETUP_ASSIST_TOOLS = ["check-setup", "enable-memory", "enable-voice", "setup-progress", "test-setup-row"]

const CHIP_STATUS: Record<StepState, McaStatusType> = {
  done: "completed",
  failed: "failed",
  running: "running",
  pending: "pending",
}

const STATE_WORDS = new Set(["working", "active", "off", "broken"])

function stepLabel(t: TFunction, step: Step): { label: string; argument?: string } {
  const base = `setup.iria.step.${step.id}`
  const detail = step.detail ?? ""
  if (/^plan\.\d+$/.test(step.id)) return { label: detail }
  const label = t(`${base}.${step.state}`, { detail, defaultValue: t(`${base}.done`, { detail }) })
  if (step.id.startsWith("overview.")) {
    return { label, argument: STATE_WORDS.has(detail) ? t(`setup.iria.state.${detail}`) : detail || undefined }
  }
  const argKey = `${base}.${step.state}Arg`
  const argument = t(argKey, { detail, defaultValue: "" })
  return { label, argument: argument || undefined }
}

function useVoiceDownloadSize(variant: string): string | undefined {
  const status = useSetupStore((s) => s.status)
  const row = status?.requirements.find((r) => r.id === "voice.notes")
  const bytes = row?.local?.offer.variants.find((v) => v.id === variant)?.downloadBytes
  if (!bytes) return undefined
  const gbs = bytes / 1_000_000_000
  return gbs >= 1 ? `${gbs.toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`
}

function useAgentName(): string {
  const [name, setName] = useState("Iria")
  useEffect(() => {
    let alive = true
    resolveIria().then((agent) => {
      if (alive && agent?.name) setName(agent.name)
    })
    return () => {
      alive = false
    }
  }, [])
  return name
}

function planOf(t: TFunction, tool: string, input: Record<string, any>, size?: string): { title: string; steps: string[] } {
  if (tool === "enable-voice") {
    const variant = String(input.variant || "small")
    const name = variant.charAt(0).toUpperCase() + variant.slice(1)
    return {
      title: t("setup.iria.plan.voice.title"),
      steps: [
        size ? t("setup.iria.plan.voice.downloadSize", { variant: name, size }) : t("setup.iria.plan.voice.download", { variant: name }),
        t("setup.iria.plan.voice.test"),
        t("setup.iria.plan.voice.activate"),
      ],
    }
  }
  const local = input.where !== "online"
  const model = String(input.model || "nomic-embed-text")
  return {
    title: local ? t("setup.iria.plan.memory.titleLocal") : t("setup.iria.plan.memory.titleOnline"),
    steps: [
      ...(local && input.download === true ? [t("setup.iria.plan.memory.download", { model })] : []),
      t("setup.iria.plan.memory.test"),
      t("setup.iria.plan.memory.activate"),
    ],
  }
}

function PlanCard({ title, steps, name }: { title: string; steps: string[]; name: string }) {
  const { t } = useTranslation()
  const permission = usePermissionControls()
  const claim = permission?.claimDetailSlot
  const setConfirm = permission?.setConfirm
  useEffect(() => (claim ? claim() : undefined), [claim])
  useEffect(() => {
    if (!setConfirm) return
    setConfirm({ allow: t("setup.iria.plan.yes"), deny: t("setup.iria.plan.no") })
    return () => setConfirm(undefined)
  }, [setConfirm, t])
  return (
    <Card pad testID="setup-assist-plan" style={{ gap: 12 }}>
      <T step="xs" tone="text2">
        {t("setup.iria.plan.eyebrow", { name })}
      </T>
      <T step="base">{title}</T>
      <View style={{ gap: 4 }}>
        {steps.map((s, i) => (
          <View key={s} style={{ flexDirection: "row", gap: 8 }}>
            <T step="code" tone="accent">
              {String(i + 1)}
            </T>
            <T step="sm" tone="text2" style={{ flex: 1 }}>
              {s}
            </T>
          </View>
        ))}
      </View>
    </Card>
  )
}

function StepLines({ steps, iconUri, findings }: { steps: Step[]; iconUri?: string; findings?: boolean }) {
  const { t } = useTranslation()
  return (
    <View style={{ gap: 8, alignItems: "flex-start" }} testID="setup-assist-steps">
      {steps.map((s) => {
        const { label, argument } = stepLabel(t, s)
        return (
          <View key={s.id} testID={`setup-assist-step-${s.id}`} style={{ maxWidth: "100%" }}>
            <CallChip
              status={findings && s.state !== "running" ? "completed" : CHIP_STATUS[s.state]}
              iconUri={iconUri}
              label={label}
              argument={argument}
            />
          </View>
        )
      })}
    </View>
  )
}

const OVERVIEW_AREAS: Record<string, { page: string; icon: string }> = {
  "overview.memory": { page: "memory", icon: "brain" },
  "overview.voice": { page: "voice", icon: "microphone" },
  "overview.mail": { page: "mail", icon: "envelope-simple" },
}

function Overview({ steps, iconUri }: { steps: Step[]; iconUri?: string }) {
  const { t } = useTranslation()
  const c = useColors()
  const openWindow = useTilingStore((s) => s.openWindow)
  const open = steps.filter((s) => OVERVIEW_AREAS[s.id] && s.detail !== "active" && s.detail !== "working")
  return (
    <View style={{ gap: 12, width: "100%" }} testID="setup-assist-overview">
      <View style={{ alignSelf: "flex-start" }}>
        <CallChip status="completed" iconUri={iconUri} label={t("setup.iria.overview.checked")} />
      </View>
      {open.length > 0 ? (
        <LGroup>
          {open.map((s) => {
            const area = OVERVIEW_AREAS[s.id]
            const key = s.id.slice("overview.".length)
            return (
              <LRow key={s.id} style={{ flexWrap: "wrap" }}>
                <Ph name={area.icon} size={18} color={c.accent} />
                <View style={{ flex: 1, minWidth: 180, gap: 2 }} testID={`setup-assist-area-${key}`}>
                  <T step="base">{t(`setup.iria.step.${s.id}.done`)}</T>
                  <T step="sm" tone="text2">
                    {s.detail === "broken" ? t("setup.iria.overview.broken") : t(`setup.iria.overview.${key}`)}
                  </T>
                </View>
                <Btn size="sm" variant="sec" onPress={() => openWindow("setup", { page: area.page }, false)}>
                  {t("setup.iria.overview.configure")}
                </Btn>
              </LRow>
            )
          })}
        </LGroup>
      ) : null}
    </View>
  )
}

function mailTestSteps(output: unknown, status: string): Step[] {
  if (status === "running") return [{ id: "mail.sent", state: "running" }]
  const ok = !!output && typeof output === "object" && (output as { ok?: boolean }).ok === true
  const message = output && typeof output === "object" ? String((output as { message?: string }).message ?? "") : ""
  return [{ id: "mail.sent", state: ok ? "done" : "failed", ...(ok ? {} : { detail: message }) }]
}

function SetupAssistBase(props: ToolCallRendererProps) {
  const { t } = useTranslation()
  const name = useAgentName()
  const tool = getShortToolName(props.toolName)
  const input = props.input ?? {}
  const size = useVoiceDownloadSize(String(input.variant || "small"))
  const pending = props.status === "pending_permission" || (props.status === "completed" && !!parsePermissionMarker(props.output))
  const parsed = props.output ? parseOutput<AssistOutput>(props.output) : null
  const output = parsed && typeof parsed === "object" ? parsed : null

  if (pending && (tool === "enable-memory" || tool === "enable-voice")) {
    const plan = planOf(t, tool, input, size)
    return <PlanCard title={plan.title} steps={plan.steps} name={name} />
  }

  if (tool === "test-setup-row") {
    return <StepLines steps={mailTestSteps(output, props.status)} iconUri={props.appIcon} />
  }

  if (props.status === "failed") {
    const denied = /denied|deneg/i.test(`${props.error ?? ""} ${props.output ?? ""}`)
    return (
      <StepLines
        steps={[{ id: denied ? "plan.declined" : "plan.failed", state: "failed", detail: denied ? undefined : props.error }]}
        iconUri={props.appIcon}
      />
    )
  }

  if (tool === "check-setup" && input.area === "overview" && output?.steps) {
    return <Overview steps={output.steps} iconUri={props.appIcon} />
  }

  if (output?.steps?.length) return <StepLines steps={output.steps} iconUri={props.appIcon} findings={tool === "check-setup"} />

  if (props.status === "running" && (tool === "enable-memory" || tool === "enable-voice")) {
    const plan = planOf(t, tool, input, size)
    return (
      <StepLines
        steps={plan.steps.map((_, i) => ({ id: `plan.${i}`, state: i === 0 ? "running" : "pending", detail: plan.steps[i] }))}
        iconUri={props.appIcon}
      />
    )
  }

  return <StepLines steps={[{ id: "check.running", state: "running" }]} iconUri={props.appIcon} />
}

export const SetupAssistRenderer = withPermissionSupport(SetupAssistBase)

export function isSetupAssistTool(props: ToolCallRendererProps): boolean {
  const tool = getShortToolName(props.toolName)
  if (tool === "test-setup-row") return props.input?.id === "email"
  return SETUP_ASSIST_TOOLS.includes(tool)
}
