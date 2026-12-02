/**
 * ModelStep — "Connect a model" (spec ONB, self-hosted only).
 *
 * The user connects a provider with the same form as the Providers window.
 * Right after it is added the backend runs one real completion (the probe,
 * ONB-REQ-8); its text is shown as the agent's first words. On success the
 * provider becomes the user's default; on failure the provider just added is
 * removed and the error is shown. Back, no Skip: without a model the agent
 * cannot answer anything.
 *
 * @spec ONB-REQ-7
 */
import React, { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Image, View } from "react-native"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { useColors } from "../../mca/primitives/useColors"
import { Btn, T } from "../../ui/ds"
import { AddProviderForm, type OAuthState } from "../AddProviderForm"
import type { StepFooterConfig } from "../StepFooter"
import { StepHeader } from "../StepHeader"

export interface ModelConnection {
  providerId: string
  providerName: string
  reply: string
  modelNote: string
}

interface ModelStepProps {
  agentName: string
  agentAvatarUrl?: string
  connection?: ModelConnection | null
  onConnection?: (connection: ModelConnection | null) => void
  onComplete: (data: { providerName: string }) => void
  setFooterConfig: (config: StepFooterConfig) => void
  registerContinueHandler: (handler: () => void) => void
}

type Phase = "form" | "probing" | "connected"

export function discoveryErrorText(
  error: string,
  t: (key: string, params?: Record<string, unknown>) => string,
  address?: string,
): string {
  const late = /^(\S+) did not answer within \d+ seconds$/.exec(error)
  if (late) return t("onboarding.endpointModels.discovery.timeout", { url: late[1] })
  if (address && /^No models discovered/.test(error)) return t("onboarding.endpointModels.discovery.ollamaEmpty", { url: address })
  const ollama = /^Cannot connect to Ollama at (\S+): (.*)$/s.exec(error)
  const found = ollama ?? /could not discover models at (\S+) .*Last error: (.*)$/s.exec(error)
  if (!found) return error
  const url = found[1].replace(/\/models$/, "")
  const last = found[2]
  const status = /HTTP (\d{3})/.exec(last)?.[1]
  if ((status === "401" || status === "403") && !ollama) return t("onboarding.endpointModels.discovery.auth", { url, status })
  if (status === "404" && !ollama) return t("onboarding.endpointModels.discovery.notFound", { url })
  if (status) return t("onboarding.endpointModels.discovery.httpError", { url, status })
  if (/returned no entries/.test(last)) return t("onboarding.endpointModels.discovery.empty", { url })
  if (/timeout/i.test(last)) return t("onboarding.endpointModels.discovery.timeout", { url })
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|Unable to connect/i.test(last)) return t("onboarding.endpointModels.discovery.unreachable", { url })
  return error
}

export function ModelStep({
  agentName,
  agentAvatarUrl,
  connection,
  onConnection,
  onComplete,
  setFooterConfig,
  registerContinueHandler,
}: ModelStepProps) {
  const { t } = useTranslation()
  const c = useColors()
  const client = getTerosClient()

  const [phase, setPhase] = useState<Phase>(connection ? "connected" : "form")
  const [adding, setAdding] = useState(false)
  const [completing, setCompleting] = useState(false)
  const [oauthState, setOauthState] = useState<OAuthState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reply, setReply] = useState(connection?.reply ?? "")
  const [providerName, setProviderName] = useState(connection?.providerName ?? "")
  const [modelNote, setModelNote] = useState(connection?.modelNote ?? "")
  const [providerId, setProviderId] = useState<string | null>(connection?.providerId ?? null)

  useEffect(() => {
    setFooterConfig({
      showBack: true,
      showSkip: false,
      continueLabel: phase === "probing" ? t("onboarding.modelStep.checking") : t("onboarding.continueButton"),
      continueDisabled: phase !== "connected",
    })
  }, [phase, t])

  const completeRef = useRef<() => void>(() => {})
  completeRef.current = () => {
    if (phase === "connected") onComplete({ providerName })
  }
  useEffect(() => {
    registerContinueHandler(() => completeRef.current())
  }, [])

  /** Probe the provider just added; keep it as default on success, remove it on failure. */
  const probe = useCallback(
    async (providerId: string, name: string, keep = false) => {
      setPhase("probing")
      setError(null)
      try {
        const res = await client.provider.test(providerId, { probe: true })
        if (!res.ok) {
          throw new Error(
            res.errorCode === "model_rejected" && res.testedModel
              ? t("onboarding.endpointModels.rejected", { models: res.testedModel, error: res.error ?? "" })
              : res.error
                ? discoveryErrorText(res.error, t)
                : t("onboarding.modelStep.noAnswer"),
          )
        }
        const chatModels = (res.models ?? []).filter((m: { gone?: boolean }) => !m.gone)
        setModelNote(
          res.testedModel && chatModels.length > 0
            ? t("onboarding.endpointModels.connected", { count: chatModels.length, model: res.testedModel })
            : "",
        )
        await client.provider.update(providerId, { isDefault: true })
        // ONB-REQ-8: a probe answered with a tool call has no text to show.
        const note =
          res.testedModel && chatModels.length > 0
            ? t("onboarding.endpointModels.connected", { count: chatModels.length, model: res.testedModel })
            : ""
        const text = res.reply || t("onboarding.modelStep.readyNoReply", { agentName })
        setReply(text)
        setProviderName(name)
        setProviderId(providerId)
        setPhase("connected")
        onConnection?.({ providerId, providerName: name, reply: text, modelNote: note })
      } catch (err) {
        if (!keep) await client.provider.delete(providerId).catch(() => undefined)
        setError(err instanceof Error ? err.message : String(err))
        setPhase("form")
      }
    },
    [client, t, agentName, onConnection],
  )

  useEffect(() => {
    if (connection) return
    let alive = true
    Promise.resolve()
      .then(() => client.provider.list())
      .then(({ providers }: { providers: Array<{ providerId: string; displayName: string; isDefault?: boolean; status?: string }> }) => {
        const current = providers.find((p) => p.isDefault && p.status === "active")
        if (alive && current) void probe(current.providerId, current.displayName, true)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const chooseAnother = () => {
    setPhase("form")
    setError(null)
  }

  const removeCurrent = async () => {
    if (providerId) await client.provider.delete(providerId).catch(() => undefined)
    setProviderId(null)
    onConnection?.(null)
    setPhase("form")
    setError(null)
  }

  const handleAdd = async (type: string, name: string, apiKey: string, config?: Record<string, any>) => {
    setAdding(true)
    setError(null)
    try {
      const { provider } = await client.provider.add({
        providerType: type,
        displayName: name,
        config,
        auth: apiKey ? { apiKey } : undefined,
      })
      await probe(provider.providerId, name)
    } catch (err) {
      setError(discoveryErrorText(err instanceof Error ? err.message : String(err), t, config?.baseUrl))
    } finally {
      setAdding(false)
    }
  }

  const handleStartOAuth = async (providerType: string) => {
    setAdding(true)
    setError(null)
    try {
      const r = await client.provider.startOAuth(providerType)
      setOauthState({
        method: r.method,
        authUrl: r.authUrl,
        verifier: r.verifier,
        userCode: r.userCode,
        interval: r.interval,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setAdding(false)
    }
  }

  const handleCompleteOAuth = async (verifier: string, callbackUrl?: string) => {
    setCompleting(true)
    try {
      const { providerId } = await client.provider.completeOAuth(verifier, callbackUrl)
      setOauthState(null)
      await probe(providerId, providerId)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setCompleting(false)
    }
  }

  return (
    <View style={{ gap: 18 }}>
      <StepHeader title={t("onboarding.modelStep.title")} description={t("onboarding.modelStep.description")} />

      {phase === "connected" ? (
        <View
          testID="model-step-connected"
          style={{ flexDirection: "row", gap: 12, padding: 16, borderRadius: 16, backgroundColor: c.nest }}
        >
          {agentAvatarUrl ? (
            <Image source={{ uri: agentAvatarUrl }} style={{ width: 36, height: 36, borderRadius: 18 }} />
          ) : null}
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <T step="12" tone="text3">
              {t("onboarding.modelStep.connectedVia", { agentName, provider: providerName })}
            </T>
            <T step="sm" testID="model-step-reply">
              {reply}
            </T>
            {modelNote ? (
              <T step="12" tone="text3" testID="model-step-model-note">
                {modelNote}
              </T>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 6 }}>
              <Btn size="sm" variant="sec" testID="model-step-change" onPress={chooseAnother}>
                {t("onboarding.modelStep.change")}
              </Btn>
              <Btn size="sm" variant="ghost" testID="model-step-remove" onPress={() => void removeCurrent()}>
                {t("onboarding.modelStep.remove")}
              </Btn>
            </View>
          </View>
        </View>
      ) : (
        <>
          {phase === "probing" ? (
            <T step="sm" tone="text2" testID="model-step-probing">
              {t("onboarding.modelStep.probing", { agentName })}
            </T>
          ) : null}
          <AddProviderForm
            embedded
            onAdd={handleAdd}
            onStartOAuth={handleStartOAuth}
            onCompleteOAuth={handleCompleteOAuth}
            onCancel={() => {
              setOauthState(null)
              setError(null)
            }}
            adding={adding}
            completing={completing}
            oauthState={oauthState}
            error={error}
          />
        </>
      )}
      {phase === "form" ? (
        <T step="12" tone="text3" testID="model-step-continue-hint">
          {t("onboarding.modelStep.continueHint")}
        </T>
      ) : null}
    </View>
  )
}
