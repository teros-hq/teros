import {
  formatSize,
  isLocalServiceBusy,
  type LocalServiceProblem,
  type LocalServiceStep,
  type LocalServiceVariantOffer,
  type LocalServiceView,
  type SetupStatus,
  stepPercent,
} from "@teros/shared"
import type { TFunction } from "i18next"
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { View } from "react-native"
import { getTerosClient } from "../../services/terosClientSingleton"
import { Badge, Btn, FieldLabel, Note, OptionRow, ProgressRow, T } from "../ui/ds"

export interface LocalServicePanelProps {
  rowId: string
  view: LocalServiceView
  onChanged: (status?: SetupStatus) => void
  pollMs?: number
}

function key(t: TFunction, serviceId: string, name: string, params: Record<string, unknown> = {}): string {
  return t(`setup.local.${serviceId}.${name}`, {
    ...params,
    defaultValue: t(`setup.local.generic.${name}`, { ...params, defaultValue: "" }),
  })
}

function sizeParams(params: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = { ...(params ?? {}) }
  if (params?.needBytes) out.need = formatSize(Number(params.needBytes))
  if (params?.freeBytes) out.free = formatSize(Number(params.freeBytes))
  return out
}

export function localProblemText(t: TFunction, serviceId: string, problem: LocalServiceProblem): string {
  const params = sizeParams(problem.params)
  return t(`setup.local.${serviceId}.problem.${problem.code}`, {
    ...params,
    defaultValue: t(`setup.local.problem.${problem.code}`, { ...params, defaultValue: problem.code }),
  })
}

function stepAmount(step: LocalServiceStep): string | undefined {
  if (!step.totalBytes) return undefined
  if (step.state === "running" || (step.state === "failed" && step.doneBytes)) {
    return `${formatSize(step.doneBytes)} / ${formatSize(step.totalBytes)}`
  }
  return formatSize(step.totalBytes)
}

function variantSub(t: TFunction, serviceId: string, v: LocalServiceVariantOffer): string {
  const base = key(t, serviceId, "variantSub", {
    download: formatSize(v.downloadBytes),
    memory: formatSize(v.memoryBytes),
    seconds: v.secondsPerNote ?? "?",
  })
  return v.problem ? `${base}\n${localProblemText(t, serviceId, v.problem)}` : base
}

export function LocalServicePanel({ rowId, view: initial, onChanged, pollMs = 1000 }: LocalServicePanelProps) {
  const { t } = useTranslation()
  const [view, setView] = useState<LocalServiceView>(initial)
  const serviceId = view.offer.id
  const usable = view.offer.variants.filter((v) => !v.problem)
  const [variant, setVariant] = useState<string>(
    initial.status.variant ??
      (usable.find((v) => v.recommended) ?? usable[0] ?? view.offer.variants[0])?.id ??
      "",
  )
  const [working, setWorking] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [message, setMessage] = useState<{ tone: "green" | "red"; text: string } | null>(null)
  const wasBusy = useRef(isLocalServiceBusy(initial.status))
  const changed = useRef(onChanged)
  changed.current = onChanged

  useEffect(() => {
    setView(initial)
  }, [initial])

  const busy = isLocalServiceBusy(view.status)

  useEffect(() => {
    if (!busy) {
      if (wasBusy.current) {
        wasBusy.current = false
        changed.current()
      }
      return
    }
    wasBusy.current = true
    let stopped = false
    const timer = setInterval(async () => {
      try {
        const next = await getTerosClient().setup.localStatus(rowId)
        if (!stopped) setView(next)
      } catch {}
    }, pollMs)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [busy, rowId, pollMs])

  const install = async (id: string) => {
    setWorking(true)
    setMessage(null)
    setConfirmRemove(false)
    try {
      setView(await getTerosClient().setup.localInstall(rowId, id))
    } catch (err: any) {
      setMessage({ tone: "red", text: err?.message ?? String(err) })
    } finally {
      setWorking(false)
    }
  }

  const cancel = async () => {
    setWorking(true)
    try {
      setView(await getTerosClient().setup.localCancel(rowId))
    } catch {}
    setWorking(false)
  }

  const remove = async () => {
    setWorking(true)
    setMessage(null)
    try {
      const out = await getTerosClient().setup.localRemove(rowId)
      setConfirmRemove(false)
      setMessage({ tone: "green", text: key(t, serviceId, "removed", { size: formatSize(out.freedBytes) }) })
      setView(await getTerosClient().setup.localStatus(rowId))
      onChanged(out.status)
    } catch (err: any) {
      const code = String(err?.message ?? "")
      setMessage({ tone: "red", text: localProblemText(t, serviceId, { code: code as any }) })
    } finally {
      setWorking(false)
    }
  }

  const { offer, status } = view
  const chosen = offer.variants.find((v) => v.id === variant)
  const variantName = (id?: string) => (id ? t(`setup.local.${serviceId}.variant.${id}`, { defaultValue: id }) : "")
  const installed = status.phase === "ready" || status.phase === "stopped"
  const showSteps = busy || status.phase === "failed"
  const problem = status.problem

  const removeBlock = (
    <View style={{ gap: 8 }}>
      {confirmRemove ? (
        <Note
          tone="amber"
          icon="trash"
          action={
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Btn size="sm" variant="ghost" testID={`local-${serviceId}-remove-keep`} onPress={() => setConfirmRemove(false)}>
                {key(t, serviceId, "keep")}
              </Btn>
              <Btn size="sm" variant="danger" testID={`local-${serviceId}-remove-confirm`} loading={working} onPress={remove}>
                {key(t, serviceId, "remove")}
              </Btn>
            </View>
          }
        >
          {key(t, serviceId, "removeConfirm", { size: formatSize(status.diskBytes) })}
        </Note>
      ) : (
        <View style={{ flexDirection: "row" }}>
          <Btn
            size="sm"
            variant="ghost"
            icon="trash"
            testID={`local-${serviceId}-remove`}
            disabled={working || busy}
            onPress={() => setConfirmRemove(true)}
          >
            {key(t, serviceId, "removeFrees", { size: formatSize(status.diskBytes) })}
          </Btn>
        </View>
      )}
    </View>
  )

  return (
    <View style={{ gap: 12 }} testID={`local-service-${serviceId}`}>
      {installed && view.active && !showSteps ? (
        <View style={{ gap: 8 }}>
          <Note tone="green" icon="check-circle">
            {key(t, serviceId, "ready", { variant: variantName(status.variant) })}
            {status.memoryBytes ? `\n${key(t, serviceId, "memoryNow", { size: formatSize(status.memoryBytes) })}` : ""}
          </Note>
          {status.phase === "stopped" ? (
            <T step="12" tone="text3">
              {key(t, serviceId, "stopped")}
            </T>
          ) : null}
          {removeBlock}
        </View>
      ) : null}

      {installed && !view.active && !showSteps ? (
        <View style={{ gap: 8 }}>
          <Note
            tone="neutral"
            icon="info"
            action={
              <Btn size="sm" variant="sec" loading={working} testID={`local-${serviceId}-use`} onPress={() => install(status.variant ?? variant)}>
                {key(t, serviceId, "useIt")}
              </Btn>
            }
          >
            {key(t, serviceId, "installedNotUsed", { variant: variantName(status.variant) })}
          </Note>
          {removeBlock}
        </View>
      ) : null}

      {!installed && !showSteps ? (
        <View style={{ gap: 10 }}>
          <T step="12" tone="text2">
            {key(t, serviceId, "what")}
          </T>
          {offer.problem ? (
            <Note tone="red" icon="warning-circle">
              {localProblemText(t, serviceId, offer.problem)}
            </Note>
          ) : (
            <View>
              <FieldLabel>{key(t, serviceId, "size")}</FieldLabel>
              <View style={{ gap: 6 }}>
                {offer.variants.map((v) => (
                  <OptionRow
                    key={v.id}
                    testID={`local-${serviceId}-variant-${v.id}`}
                    on={variant === v.id}
                    disabled={!!v.problem}
                    title={variantName(v.id)}
                    sub={variantSub(t, serviceId, v)}
                    right={v.recommended ? <Badge tone="g" sm>{key(t, serviceId, "recommended")}</Badge> : undefined}
                    onPress={() => setVariant(v.id)}
                  />
                ))}
                <T step="12" tone="text3">
                  {key(t, serviceId, "processor", {
                    seconds: chosen?.secondsPerNote ?? "?",
                    disk: formatSize(chosen?.diskBytes),
                  })}
                </T>
              </View>
            </View>
          )}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Btn
              size="sm"
              variant="primary"
              icon="download-simple"
              testID={`local-${serviceId}-install`}
              loading={working}
              disabled={!!offer.problem || !chosen || !!chosen.problem || working}
              onPress={() => install(variant)}
            >
              {key(t, serviceId, "start")}
            </Btn>
            {chosen?.problem ? (
              <T step="12" tone="text3">
                {localProblemText(t, serviceId, chosen.problem)}
              </T>
            ) : null}
          </View>
        </View>
      ) : null}

      {showSteps ? (
        <View style={{ gap: 10 }} testID={`local-${serviceId}-progress`}>
          {status.steps.map((s) => (
            <ProgressRow
              key={s.id}
              testID={`local-${serviceId}-step-${s.id}`}
              label={key(t, serviceId, `step.${s.id}`, { variant: variantName(status.variant) })}
              state={s.state}
              amount={stepAmount(s)}
              percent={stepPercent(s)}
            />
          ))}
          {busy ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <Btn size="sm" variant="ghost" icon="x" testID={`local-${serviceId}-cancel`} disabled={working} onPress={cancel}>
                {key(t, serviceId, "cancel")}
              </Btn>
              <T step="12" tone="text3">
                {key(t, serviceId, "keepsGoing")}
              </T>
            </View>
          ) : null}
          {!busy && problem ? (
            <View style={{ gap: 8 }}>
              <Note tone="red" icon="warning-circle">
                {localProblemText(t, serviceId, problem)}
              </Note>
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Btn
                  size="sm"
                  variant="sec"
                  icon="arrow-clockwise"
                  testID={`local-${serviceId}-retry`}
                  loading={working}
                  onPress={() => install(status.variant ?? variant)}
                >
                  {key(t, serviceId, "retry")}
                </Btn>
                {status.diskBytes ? removeBlock : null}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {problem && !showSteps && !busy ? (
        <Note tone="red" icon="warning-circle">
          {localProblemText(t, serviceId, problem)}
        </Note>
      ) : null}
      {message ? (
        <Note tone={message.tone} icon={message.tone === "green" ? "check-circle" : "warning-circle"}>
          {message.text}
        </Note>
      ) : null}
    </View>
  )
}
