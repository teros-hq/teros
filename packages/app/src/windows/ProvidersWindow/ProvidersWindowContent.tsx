/**
 * Providers Window Content
 *
 * Manage user's LLM providers (API keys):
 * - List connected providers
 * - Add new provider (API key / OAuth)
 * - Auto-test connection (runs on card expand — no manual button)
 * - Delete provider
 *
 * OS prototype vocabulary (design-testing): a Page on the sheet with a
 * PageHead (eyebrow · serif title · lead · violet "add" pill), one LGroup of
 * provider rows (logo tile · name · status Badge · meta · caret) that expand
 * to a nested panel (retention notice, default-model OptionRows, actions).
 */

import React, { useEffect, useRef, useState } from "react"
import { Platform, Pressable, View } from "react-native"
import { useEdition } from "../../config/edition"
import { useAuthStore } from "../../store/authStore"
import { isAdminRole } from "../../services/windowRegistry"
import { getTerosClient } from "../../services/terosClientSingleton"
import type { ModelSettingInput } from "../../services/ProviderApi"
import { FullscreenLoader } from "../../components/ui"
import { useTranslation } from "react-i18next"
import {
  AddProviderForm,
  PROVIDER_TYPES,
  type OAuthState,
} from "../../components/onboarding/AddProviderForm"
import { discoveryErrorText } from "../../components/onboarding/steps/ModelStep"
import { hasProviderIcon, ProviderIcon } from "../../components/providers/ProviderIcons"
import { matchesModelQuery, ModelOptionRow, ModelSearchField } from "../../components/providers/ModelOptions"
import { isRemovedProviderType, resolveRetention } from "@teros/shared"
import {
  RetentionBadge,
  RetentionConfirmModal,
  RetentionNotice,
  useRetentionGuard,
} from "../../components/dataRetention"
import { useColors } from "../../components/mca/primitives/useColors"
import {
  Badge,
  Btn,
  Card,
  EmptyState,
  Field,
  FieldHelp,
  FieldLabel,
  IconBtn,
  LGroup,
  OptionRow,
  Page,
  PageHead,
  Ph,
  SectionLabel,
  T,
  type BadgeTone,
} from "../../components/ui/ds"

/** The 44px logo tile of a provider row (`.prov-logo`): brand glyph on a
 *  tint of the brand colour, a Phosphor key when the type is unknown. */
function ProviderLogo({ providerType, color }: { providerType: string; color?: string }) {
  const c = useColors()
  const tint = color || c.accent
  return (
    <View
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        backgroundColor: `${tint}1F`,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      {/* No brand glyph for this type — fall back to a key */}
      {hasProviderIcon(providerType) ? (
        <ProviderIcon providerType={providerType} size={20} color={tint} />
      ) : (
        <Ph name="key" size={20} color={tint} />
      )}
    </View>
  )
}

interface UserProvider {
  providerId: string
  providerType: string
  displayName: string
  /** Provider config (e.g. zhipu `useChina`) — needed to resolve the retention
   * tier accurately (otherwise a China-routed zhipu shows the softer z.ai tier). */
  config?: Record<string, unknown>
  models: Array<{
    modelId: string
    modelString: string
    capabilities: {
      streaming: boolean
      tools: boolean
      vision: boolean
    }
    kind?: string
    gone?: boolean
    context?: { maxTokens: number; maxOutputTokens: number }
    detected?: { tools?: boolean; vision?: boolean; context?: boolean }
  }>
  otherModels?: Array<{ modelId: string; modelString: string; kind?: string }>
  defaultModelId?: string
  isDefault: boolean
  priority: number
  status: "active" | "error" | "disabled"
  lastTestedAt?: string
  errorMessage?: string
  createdAt: string
}

export function runsOnOwnMachine(baseUrl: unknown): boolean {
  let host: string
  try {
    host = new URL(String(baseUrl)).hostname.replace(/^\[|\]$/g, "").toLowerCase()
  } catch {
    return false
  }
  if (!host.includes(".") && !host.includes(":")) return true
  if (host === "host.docker.internal" || /\.(localhost|local|lan|home\.arpa)$/.test(host)) return true
  if (host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return true
  const v4 = host.split(".").map(Number)
  if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = v4
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}

// ── StatusBadge ───────────────────────────────────────────────────────────────

const STATUS_TONE: Record<string, BadgeTone> = { active: "g", error: "r", disabled: "muted" }

function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation()
  return (
    <Badge tone={STATUS_TONE[status] ?? "muted"} dot>
      {t(`providers.status.${status}`, { defaultValue: status })}
    </Badge>
  )
}

function ModelSettingsEditor({
  model,
  modelString,
  setting,
  onSave,
  onClose,
}: {
  model?: UserProvider["models"][number]
  modelString: string
  setting?: ModelSettingInput
  onSave: (setting: ModelSettingInput) => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const [temperature, setTemperature] = useState(setting?.temperature?.toString() ?? "")
  const [contextWindow, setContextWindow] = useState(setting?.contextWindow?.toString() ?? "")
  const [maxOutput, setMaxOutput] = useState(setting?.maxOutputTokens?.toString() ?? "")
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const num = (v: string) => (v.trim() ? Number(v.trim()) : null)
  const save = async () => {
    setSaving(true)
    setFailure(null)
    try {
      await onSave({
        model: modelString,
        temperature: num(temperature),
        contextWindow: num(contextWindow),
        maxOutputTokens: num(maxOutput),
      })
      onClose()
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <Card nested pad={12} style={{ marginTop: 8, gap: 8 }} testID="provider-model-settings">
      <T step="sm">{t("onboarding.endpointModels.settingsFor", { model: modelString })}</T>
      <FieldLabel>{t("onboarding.endpointModels.temperature")}</FieldLabel>
      <Field value={temperature} onChangeText={setTemperature} keyboardType="decimal-pad" testID="provider-model-temperature" />
      <FieldHelp style={{ marginTop: 0 }}>{t("onboarding.endpointModels.temperatureHint")}</FieldHelp>
      <FieldLabel>{t("onboarding.endpointModels.contextWindow")}</FieldLabel>
      <Field value={contextWindow} onChangeText={setContextWindow} keyboardType="number-pad" testID="provider-model-context" />
      <FieldLabel>{t("onboarding.endpointModels.maxOutput")}</FieldLabel>
      <Field value={maxOutput} onChangeText={setMaxOutput} keyboardType="number-pad" testID="provider-model-output" />
      {model?.context ? (
        <FieldHelp style={{ marginTop: 0 }}>
          {t("onboarding.endpointModels.limitHint", {
            context: model.context.maxTokens.toLocaleString(),
            output: model.context.maxOutputTokens.toLocaleString(),
            source: model.detected?.context
              ? t("onboarding.endpointModels.fromEndpoint")
              : t("onboarding.endpointModels.assumed"),
          })}
        </FieldHelp>
      ) : null}
      {failure ? <FieldHelp error>{failure}</FieldHelp> : null}
      <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        <Btn variant="ghost" size="sm" onPress={onClose}>
          {t("onboarding.endpointModels.close")}
        </Btn>
        <Btn variant="sec" size="sm" onPress={save} loading={saving} disabled={saving} testID="provider-model-save">
          {saving ? t("onboarding.endpointModels.saving") : t("onboarding.endpointModels.save")}
        </Btn>
      </View>
    </Card>
  )
}

// ── ProviderCard ──────────────────────────────────────────────────────────────

export function ProviderCard({
  provider,
  onTest,
  onDelete,
  onSetDefault,
  onSetDefaultModel,
  onSaveModelSetting,
  testing,
  settingDefault,
  readOnly = false,
}: {
  provider: UserProvider
  onTest: () => void
  onDelete: () => void
  onSetDefault: () => void
  onSetDefaultModel: (modelId: string | null) => void
  onSaveModelSetting?: (setting: ModelSettingInput) => Promise<void>
  testing: boolean
  settingDefault: boolean
  readOnly?: boolean
}) {
  const { t } = useTranslation()
  const c = useColors()
  const [expanded, setExpanded] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [hover, setHover] = useState(false)
  const [modelQuery, setModelQuery] = useState("")
  const [editingModel, setEditingModel] = useState<string | null>(null)
  const { guard, modalProps } = useRetentionGuard()
  const selfHosted = useEdition() === "self-hosted"
  const discovered = selfHosted && provider.providerType === "openai-compatible"
  const query = modelQuery.trim().toLowerCase()
  const listedModels = provider.models.filter((m) => matchesModelQuery(m, query))
  const otherModels = provider.otherModels ?? []
  const otherKinds = Array.from(new Set(otherModels.map((m) => m.kind ?? "other")))
    .map((k) => t(`onboarding.endpointModels.kinds.${k}`))
    .join(", ")
  const removed = isRemovedProviderType(provider.providerType)
  const typeInfo = PROVIDER_TYPES.find((pt) => pt.id === provider.providerType)
  const answered = provider.models.length > 0 && !!provider.lastTestedAt
  const silent = selfHosted && !answered && provider.status === "active"
  const retention =
    provider.providerType === "ollama" && !(answered && runsOnOwnMachine(provider.config?.baseUrl))
      ? resolveRetention("")
      : resolveRetention(provider.providerType, provider.config)

  // Auto-test on access: re-run the provider test each time the card is expanded
  // (every access) so status/models stay fresh without a manual button. The ref
  // keeps the effect independent of onTest's identity (the parent passes a new
  // arrow every render) and prevents re-firing while the card stays open; it
  // resets on collapse so re-expanding tests again.
  const onTestRef = useRef(onTest)
  onTestRef.current = onTest
  const autoTestedRef = useRef(false)
  useEffect(() => {
    if (removed) return
    if (expanded && !readOnly) {
      if (!autoTestedRef.current) {
        autoTestedRef.current = true
        onTestRef.current()
      }
    } else {
      autoTestedRef.current = false
    }
  }, [expanded, readOnly, removed])

  const meta = removed
    ? (provider.errorMessage ?? "")
    : [
        typeInfo?.name || provider.providerType,
        t("providers.modelCount", { count: provider.models.length }),
        (discovered
          ? provider.models.find((m) => m.modelId === provider.defaultModelId)?.modelString
          : provider.defaultModelId) || null,
      ]
        .filter(Boolean)
        .join(" · ")

  return (
    <View>
      {/* Header row */}
      <Pressable
        testID="provider-card-header"
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        {...(Platform.OS === "web"
          ? ({ onHoverIn: () => setHover(true), onHoverOut: () => setHover(false) } as any)
          : {})}
        style={[
          {
            flexDirection: "row",
            alignItems: "center",
            gap: 14,
            paddingVertical: 12,
            paddingHorizontal: 16,
            backgroundColor: hover || expanded ? c.nestHover : "transparent",
          },
          Platform.OS === "web"
            ? ({ cursor: "pointer", transition: "background 0.25s" } as any)
            : null,
        ]}
      >
        <ProviderLogo providerType={provider.providerType} color={typeInfo?.color} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <T step="base" ellipsis style={{ flexShrink: 1 }}>
              {provider.displayName}
            </T>
            <StatusBadge status={silent ? "unverified" : provider.status} />
            <RetentionBadge info={retention} compact />
            {provider.isDefault && (
              <Badge tone="i" icon="lightning" cap>
                {t("providers.defaultBadge")}
              </Badge>
            )}
          </View>
          <T step="12" tone="text3" ellipsis>
            {meta}
          </T>
        </View>
        <Ph name={expanded ? "caret-up" : "caret-down"} size={14} color={c.text3} />
      </Pressable>

      {/* Expanded Content */}
      {expanded && (
        <View
          style={{
            paddingHorizontal: 16,
            paddingBottom: 16,
            paddingTop: 4,
            gap: 12,
            borderTopWidth: 1,
            borderTopColor: c.border,
          }}
        >
          <View style={{ marginTop: 8 }}>
            <RetentionNotice info={retention} />
          </View>
          {provider.errorMessage && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                padding: 10,
                paddingHorizontal: 12,
                borderRadius: 10,
                backgroundColor: c.tint.r.bg,
                borderWidth: 1,
                borderColor: c.tint.r.bd,
              }}
            >
              <Ph name="warning-circle" size={14} color={c.tint.r.tx} />
              <T step="12" color={c.tint.r.tx} style={{ flex: 1 }}>
                {provider.errorMessage}
              </T>
            </View>
          )}
          {provider.isDefault && (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                padding: 10,
                paddingHorizontal: 12,
                borderRadius: 10,
                backgroundColor: c.tint.i.bg,
                borderWidth: 1,
                borderColor: c.tint.i.bd,
              }}
            >
              <Ph name="lightning" size={13} color={c.tint.i.tx} />
              <T step="12" color={c.tint.i.tx} style={{ flex: 1 }}>
                {t("providers.defaultDescription")}
              </T>
            </View>
          )}
          {/* Default model selector */}
          {provider.models.length > 0 && (
            <View>
              <FieldLabel>{t("providers.defaultModel")}</FieldLabel>
              <ModelSearchField
                count={provider.models.length}
                value={modelQuery}
                onChangeText={setModelQuery}
                containerStyle={{ marginBottom: 8 }}
                testID="provider-model-search"
              />
              <Card nested pad={4}>
                <OptionRow
                  on={!provider.defaultModelId}
                  disabled={readOnly}
                  title={t("providers.noDefaultModel")}
                  onPress={() => onSetDefaultModel(null)}
                />
                {listedModels.map((model) => (
                  <ModelOptionRow
                    key={model.modelId}
                    model={model}
                    discovered={discovered}
                    on={provider.defaultModelId === model.modelId}
                    catalogTitle={model.modelId}
                    catalogSub={model.modelString !== model.modelId ? model.modelString : undefined}
                    discoveredSub={model.kind ? undefined : t("onboarding.endpointModels.notDeclared")}
                    disabled={readOnly || (model.gone && provider.defaultModelId !== model.modelId)}
                    testID={`provider-model-${model.modelString}`}
                    right={
                      discovered && onSaveModelSetting && !model.gone ? (
                        <IconBtn
                          icon="sliders-horizontal"
                          sm
                          plain
                          on={editingModel === model.modelString}
                          title={t("onboarding.endpointModels.editSettings")}
                          testID={`provider-model-settings-${model.modelString}`}
                          onPress={() =>
                            setEditingModel(editingModel === model.modelString ? null : model.modelString)
                          }
                        />
                      ) : undefined
                    }
                    onPress={() =>
                      guard(retention, model.modelId, discovered ? model.modelString : model.modelId, () =>
                        onSetDefaultModel(model.modelId),
                      )
                    }
                  />
                ))}
                {query && listedModels.length === 0 ? (
                  <FieldHelp style={{ marginHorizontal: 12, marginBottom: 8 }}>
                    {t("onboarding.endpointModels.noMatch", { query: modelQuery })}
                  </FieldHelp>
                ) : null}
              </Card>
              {editingModel && onSaveModelSetting ? (
                <ModelSettingsEditor
                  key={editingModel}
                  model={provider.models.find((m) => m.modelString === editingModel)}
                  setting={(Array.isArray(provider.config?.modelSettings) ? (provider.config!.modelSettings as ModelSettingInput[]) : []).find(
                    (s) => s.model === editingModel,
                  )}
                  modelString={editingModel}
                  onSave={onSaveModelSetting}
                  onClose={() => setEditingModel(null)}
                />
              ) : null}
              {selfHosted && otherModels.length > 0 ? (
                <FieldHelp>
                  {t("onboarding.endpointModels.others", { count: otherModels.length, kinds: otherKinds })}
                </FieldHelp>
              ) : null}
            </View>
          )}
          {testing ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Ph name="circle-notch" size={13} color={c.text3} />
              <T step="12" tone="text3">
                {t("providers.testing")}
              </T>
            </View>
          ) : (
            provider.lastTestedAt && (
              <T step="12" tone="text3">
                {t("providers.lastTested", {
                  date: new Date(provider.lastTestedAt).toLocaleString(),
                })}
              </T>
            )
          )}
          {/* Actions */}
          <View
            style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}
          >
            {confirmDelete ? (
              <>
                <Btn variant="ghost" size="sm" onPress={() => setConfirmDelete(false)}>
                  {t("common.cancel")}
                </Btn>
                <Btn variant="danger" size="sm" icon="trash" onPress={onDelete}>
                  {t("providers.confirmDelete")}
                </Btn>
              </>
            ) : (
              <>
                {discovered && (
                  <Btn
                    variant="ghost"
                    size="sm"
                    icon="arrows-clockwise"
                    onPress={onTest}
                    disabled={readOnly || testing}
                    testID="provider-refresh-models"
                  >
                    {testing ? t("onboarding.endpointModels.refreshing") : t("onboarding.endpointModels.refresh")}
                  </Btn>
                )}
                {!provider.isDefault && provider.status === "active" && !silent && (
                  <Btn
                    variant="sec"
                    size="sm"
                    icon="lightning"
                    onPress={onSetDefault}
                    disabled={readOnly || settingDefault}
                    loading={settingDefault}
                  >
                    {t("providers.setAsDefault")}
                  </Btn>
                )}
                <Btn
                  variant="dangerSoft"
                  size="sm"
                  icon="trash"
                  disabled={readOnly}
                  onPress={() => setConfirmDelete(true)}
                >
                  {t("common.delete")}
                </Btn>
              </>
            )}
          </View>
        </View>
      )}
      <RetentionConfirmModal {...modalProps} />
    </View>
  )
}

// ── ProvidersWindowContent ────────────────────────────────────────────────────

export interface ProvidersWindowContentProps {
  windowId: string
}

export function ProvidersWindowContent({ windowId }: ProvidersWindowContentProps) {
  const { t } = useTranslation()
  const c = useColors()
  const client = getTerosClient()
  const edition = useEdition()
  const readOnly = useAuthStore((s) => edition === "self-hosted" && !isAdminRole(s.user?.role))

  const [providers, setProviders] = useState<UserProvider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [adding, setAdding] = useState(false)
  const [completing, setCompleting] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  const [settingDefaultId, setSettingDefaultId] = useState<string | null>(null)

  // OAuth state (persisted across re-renders, cleared on success/cancel)
  const [oauthState, setOauthState] = useState<OAuthState | null>(null)

  // `silent` refreshes the list without toggling the fullscreen loader, which
  // would otherwise unmount every card and collapse the one the user just opened.
  // Used by the auto-test-on-expand flow so the expanded card refreshes in place.
  const loadProviders = async (opts?: { silent?: boolean }) => {
    try {
      if (!opts?.silent) setLoading(true)
      const result = await client.provider.list()
      setProviders(result.providers)
      setError(null)
    } catch (err) {
      console.error("Failed to load providers:", err)
      setError(err instanceof Error ? err.message : t("errors.providers.loadFailed"))
    } finally {
      if (!opts?.silent) setLoading(false)
    }
  }

  useEffect(() => {
    if (client.isConnected()) {
      loadProviders()
    } else {
      const onConnected = () => {
        loadProviders()
        client.off("connected", onConnected)
      }
      client.on("connected", onConnected)
      return () => {
        client.off("connected", onConnected)
      }
    }
  }, [client])

  const keepOnlyIfAnswers = async (providerId: string) => {
    const res = await client.provider
      .test(providerId, { probe: true })
      .catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e), errorCode: undefined, testedModel: undefined }))
    if (!res.ok) {
      await client.provider.delete(providerId).catch(() => undefined)
      throw new Error(
        res.errorCode === "model_rejected" && res.testedModel
          ? t("onboarding.endpointModels.rejected", { models: res.testedModel, error: res.error ?? "" })
          : res.error || t("onboarding.modelStep.noAnswer"),
      )
    }
  }

  const handleAddProvider = async (
    type: string,
    name: string,
    apiKey: string,
    config?: Record<string, any>,
  ) => {
    const selfHosted = edition === "self-hosted"
    try {
      setAdding(true)
      if (selfHosted) setError(null)
      const { provider: newProvider } = await client.provider.add({
        providerType: type,
        displayName: name,
        config,
        auth: apiKey ? { apiKey } : undefined,
      })
      if (selfHosted) {
        await keepOnlyIfAnswers(newProvider.providerId)
        setShowAddForm(false)
      } else {
        setShowAddForm(false)
        try {
          await client.provider.test(newProvider.providerId)
        } catch (testErr) {
          console.warn("[ProvidersWindowContent] Auto-test failed:", testErr)
        }
      }
      await loadProviders()
    } catch (err) {
      console.error("Failed to add provider:", err)
      const message = err instanceof Error ? err.message : t("errors.providers.addFailed")
      setError(selfHosted ? discoveryErrorText(message, t, config?.baseUrl) : message)
    } finally {
      setAdding(false)
    }
  }

  const handleTestProvider = async (providerId: string) => {
    try {
      setTestingId(providerId)
      await client.provider.test(providerId)
      // Silent refresh: keep the expanded card mounted so it updates in place
      // instead of flashing the fullscreen loader and collapsing.
      await loadProviders({ silent: true })
    } catch (err) {
      console.error("Failed to test provider:", err)
    } finally {
      setTestingId(null)
    }
  }

  const handleDeleteProvider = async (providerId: string) => {
    try {
      await client.provider.delete(providerId)
      await loadProviders()
    } catch (err) {
      console.error("Failed to delete provider:", err)
      setError(err instanceof Error ? err.message : t("errors.providers.deleteFailed"))
    }
  }

  const handleSetDefault = async (providerId: string) => {
    try {
      setSettingDefaultId(providerId)
      await client.provider.update(providerId, { isDefault: true })
      // Optimistic update: reflect immediately in UI
      setProviders((prev) => prev.map((p) => ({ ...p, isDefault: p.providerId === providerId })))
    } catch (err) {
      console.error("Failed to set default provider:", err)
      setError(err instanceof Error ? err.message : t("errors.providers.setDefaultFailed"))
      await loadProviders()
    } finally {
      setSettingDefaultId(null)
    }
  }

  const handleSetDefaultModel = async (providerId: string, modelId: string | null) => {
    try {
      await client.provider.update(providerId, { defaultModelId: modelId ?? null })
      // Optimistic update
      setProviders((prev) =>
        prev.map((p) =>
          p.providerId === providerId ? { ...p, defaultModelId: modelId ?? undefined } : p,
        ),
      )
    } catch (err) {
      console.error("Failed to set default model:", err)
      setError(err instanceof Error ? err.message : t("errors.providers.setDefaultModelFailed"))
      await loadProviders()
    }
  }

  const handleStartOAuth = async (providerType: string) => {
    try {
      setAdding(true)
      const result = await client.provider.startOAuth(providerType)
      setOauthState({
        method: result.method,
        authUrl: result.authUrl,
        verifier: result.verifier,
        userCode: result.userCode,
        interval: result.interval,
      })
    } catch (err) {
      console.error("Failed to start OAuth:", err)
      setError(err instanceof Error ? err.message : t("errors.providers.oauthStartFailed"))
    } finally {
      setAdding(false)
    }
  }

  const handleCompleteOAuth = async (verifier: string, callbackUrl?: string) => {
    const selfHosted = edition === "self-hosted"
    try {
      setCompleting(true)
      if (selfHosted) setError(null)
      const { providerId } = await client.provider.completeOAuth(verifier, callbackUrl)
      if (selfHosted) {
        setOauthState(null)
        await keepOnlyIfAnswers(providerId)
      } else {
        try {
          await client.provider.test(providerId)
        } catch (testErr) {
          console.warn("[ProvidersWindowContent] Auto-test failed:", testErr)
        }
      }
      setShowAddForm(false)
      setOauthState(null)
      await loadProviders()
    } catch (err) {
      console.error("Failed to complete OAuth:", err)
      const message = err instanceof Error ? err.message : t("errors.providers.oauthCompleteFailed")
      setError(selfHosted ? discoveryErrorText(message, t) : message)
    } finally {
      setCompleting(false)
    }
  }

  const handleCancelForm = () => {
    setShowAddForm(false)
    setOauthState(null)
  }

  if (loading) {
    return <FullscreenLoader variant="default" label={t("common.loading")} />
  }

  return (
    <Page>
      <PageHead
        eyebrow={t("nav.account", { defaultValue: "Account" })}
        title={t("providers.myProviders")}
        lead={t("windows.myProvidersSub")}
        actions={
          !showAddForm ? (
            <Btn
              variant="primary"
              icon="plus"
              disabledReason={readOnly ? t("providers.adminOnly") : undefined}
              testID="providers-add"
              onPress={() => setShowAddForm(true)}
            >
              {t("providers.add")}
            </Btn>
          ) : undefined
        }
      />

      {/* Error */}
      {error && (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            padding: 12,
            paddingHorizontal: 14,
            borderRadius: 10,
            backgroundColor: c.tint.r.bg,
            borderWidth: 1,
            borderColor: c.tint.r.bd,
            marginBottom: 16,
          }}
        >
          <Ph name="warning-circle" size={16} color={c.tint.r.tx} />
          <T step="sm" color={c.tint.r.tx} style={{ flex: 1 }}>
            {error}
          </T>
          <IconBtn
            icon="x"
            plain
            sm
            danger
            onPress={() => setError(null)}
            title={t("common.close")}
          />
        </View>
      )}

      {/* Add Form */}
      {showAddForm && (
        <View style={{ marginBottom: 20 }}>
          <AddProviderForm
            onAdd={handleAddProvider}
            onStartOAuth={handleStartOAuth}
            onCompleteOAuth={handleCompleteOAuth}
            onCancel={handleCancelForm}
            adding={adding}
            completing={completing}
            oauthState={oauthState}
          />
        </View>
      )}

      {/* Providers List */}
      {providers.length > 0 ? (
        <>
          <SectionLabel
            label={t("nav.providers", { defaultValue: "Providers" })}
            count={providers.length}
          />
          <LGroup>
            {providers.map((provider) => (
              <ProviderCard
                key={provider.providerId}
                provider={provider}
                onTest={() => handleTestProvider(provider.providerId)}
                onDelete={() => handleDeleteProvider(provider.providerId)}
                onSetDefault={() => handleSetDefault(provider.providerId)}
                onSetDefaultModel={(modelId) =>
                  handleSetDefaultModel(provider.providerId, modelId ?? null)
                }
                readOnly={readOnly}
                onSaveModelSetting={readOnly || edition !== "self-hosted" ? undefined : async (setting) => {
                  await client.provider.update(provider.providerId, { modelSetting: setting })
                  await loadProviders({ silent: true })
                }}
                testing={testingId === provider.providerId}
                settingDefault={settingDefaultId === provider.providerId}
              />
            ))}
          </LGroup>
        </>
      ) : (
        !showAddForm && (
          <Card>
            <EmptyState
              icon="key"
              title={t("providers.empty")}
              text={t("windows.myProvidersSub")}
              action={
                <Btn variant="primary" icon="plus" disabled={readOnly} onPress={() => setShowAddForm(true)}>
                  {t("providers.addProvider")}
                </Btn>
              }
            />
          </Card>
        )
      )}
    </Page>
  )
}
