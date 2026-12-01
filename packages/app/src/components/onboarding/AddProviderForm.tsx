/**
 * AddProviderForm — Standalone extracted component
 *
 * Extracted from ProvidersWindowContent.tsx as a standalone form (its only
 * caller today). It previously also backed the onboarding ProviderStep, which
 * was removed when onboarding moved to Teros-by-default.
 *
 * Includes all sub-components it depends on:
 *   - PROVIDER_TYPES constant
 *   - OAuthState type
 *   - DeviceFlowPanel
 *   - CallbackUrlPanel
 *   - AddProviderForm (default export)
 */

import { phIcon } from "../ui/ds/phIcon"
import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Linking, Platform } from 'react-native'
import { Button, Input, Text, XStack, YStack } from 'tamagui'
import { colors as semanticColors } from '../mca/primitives/colors'
import { useColors } from '../mca/primitives/useColors'
import { useEdition } from '../../config/edition'
import { hasProviderIcon, ProviderIcon } from '../providers/ProviderIcons'

// Phosphor (DS icon family) in place of Lucide, same component shape.
const Check = phIcon("check")
const ChevronDown = phIcon("caret-down")
const Cloud = phIcon("cloud")
const Copy = phIcon("copy")
const ExternalLink = phIcon("arrow-square-out")
const Eye = phIcon("eye")
const EyeOff = phIcon("eye-slash")
const Key = phIcon("key")
const Loader2 = phIcon("circle-notch")
const X = phIcon("x")

// ── Edition gate (TER-EDITION) ────────────────────────────────────────────────
// Local Ollama is self-hosted-only: the daemon would run on the shared cloud
// backend, which nobody owns. The edition comes from the backend at runtime
// (ONB-REQ-1, `useEdition`), not from the bundle; the entry is marked
// `selfHostedOnly` and filtered when the list renders. The backend rejects
// provider.add 'ollama' in cloud regardless (defense in depth).

// ── Helpers ───────────────────────────────────────────────────────────────────

function openUrl(url: string) {
  if (Platform.OS === 'web') {
    window.open(url, '_blank', 'noopener,noreferrer')
  } else {
    Linking.openURL(url)
  }
}

function copyToClipboard(text: string) {
  if (Platform.OS === 'web' && navigator.clipboard) {
    navigator.clipboard.writeText(text)
  }
}

// ── PROVIDER_TYPES ────────────────────────────────────────────────────────────

export interface ProviderTypeInfo {
  id: string
  name: string
  description: string
  color: string
  placeholder: string
  authType: 'apiKey' | 'oauth' | 'url' | 'none' | 'openai-compatible'
  oauthMethod?: 'callback-url' | 'device-flow'
  /**
   * Hidden entries stay in this array — ProvidersWindowContent resolves the
   * metadata (name, color) of ALREADY-CONNECTED providers via .find() — but
   * they are not offered in the add-provider selection list, so no NEW
   * connections can be started from the UI.
   */
  hidden?: boolean
  /** Only offered on the self-hosted edition (TER-EDITION). */
  selfHostedOnly?: boolean
  cloudOnly?: boolean
  cloudDescription?: string
}

export const PROVIDER_TYPES: ProviderTypeInfo[] = [
  {
    id: 'anthropic',
    name: 'Anthropic',
    description: 'Claude models (Sonnet, Opus, Haiku)',
    color: '#D97706',
    placeholder: 'sk-ant-api03-...',
    authType: 'apiKey' as const,
  },
  {
    // @fixme nira - 2026.10.30 : hidden per Pablo's 2026-10-30 decision (ToS risk —
    // anthropic.com/legal/consumer-terms "automated or non-human means", and
    // code.claude.com/docs/en/legal-and-compliance prohibits Claude.ai login in
    // third-party apps). Do NOT remove the entry: existing connections resolve
    // their metadata through this array. Full removal is a future step if ToS
    // or priority demands it — see docs/providers/20261030_oauth-subscriptions-hidden.md
    id: 'anthropic-oauth',
    name: 'Claude Pro/Max',
    description: 'Use your Claude Pro or Max subscription (OAuth)',
    color: '#D97706',
    placeholder: '',
    authType: 'oauth' as const,
    oauthMethod: 'callback-url' as const,
    hidden: true,
  },
  {
    // @fixme nira - 2026.10.30 : hidden per Pablo's 2026-10-30 decision (ToS gray
    // zone — openai.com/policies/sign-in-with-chatgpt-terms supports the flow
    // only for the user's own use). Do NOT remove the entry: existing connections
    // resolve their metadata through this array. Full removal is a future step
    // if ToS or priority demands it — see docs/providers/20261030_oauth-subscriptions-hidden.md
    id: 'openai-codex-oauth',
    name: 'ChatGPT Pro/Plus (Codex)',
    description: 'Use your ChatGPT Pro or Plus subscription for Codex models',
    color: '#10B981',
    placeholder: '',
    authType: 'oauth' as const,
    oauthMethod: 'device-flow' as const,
    hidden: true,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'GPT-4, GPT-5, o3 models',
    color: '#10B981',
    placeholder: 'sk-proj-...',
    authType: 'apiKey' as const,
  },
  {
    id: 'google',
    name: 'Google Gemini',
    description: 'Gemini 2.5 Pro, 2.5 Flash, 2.0 Flash — 1M context',
    color: '#4285F4',
    placeholder: 'AIzaSy...',
    authType: 'apiKey' as const,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    description: 'Access 400+ models with one API key',
    color: '#6366F1',
    placeholder: 'sk-or-v1-...',
    authType: 'apiKey' as const,
  },
  {
    id: 'zhipu',
    name: 'Zhipu AI',
    description: 'GLM-5.2, GLM-5.1, GLM-5, GLM-4.7 and more (general purpose)',
    color: '#EC4899',
    placeholder: 'your-api-key',
    authType: 'apiKey' as const,
  },
  {
    id: 'zhipu-coding',
    name: 'Zhipu AI Coding',
    description: 'GLM-5.2, GLM-5.1, GLM-5, GLM-4.7 via coding API (subscription)',
    color: '#EC4899',
    placeholder: 'your-api-key',
    authType: 'apiKey' as const,
  },
  {
    id: 'ollama',
    name: 'Ollama Local',
    description: 'Local models via Ollama (no API key needed)',
    color: '#F97316',
    placeholder: 'http://localhost:11434',
    authType: 'url' as const,
    // TER-EDITION: local Ollama is self-hosted-only. Hidden in cloud builds
    // (metadata still resolves for already-connected records); the backend
    // rejects provider.add 'ollama' in cloud regardless (defense in depth).
    selfHostedOnly: true,
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    description: 'Hosted large models by Ollama — qwen3-coder:480b, deepseek-v3.1:671b and more',
    color: '#F97316',
    placeholder: 'sk-ollama-...',
    authType: 'apiKey' as const,
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    description: 'MiniMax M2 models — Token Plan (Anthropic-compatible)',
    color: '#3B82F6',
    placeholder: 'your-minimax-api-key',
    authType: 'apiKey' as const,
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    description: 'Your own Cloudflare account — Kimi K2.5 & K2.6',
    cloudDescription: 'Your own Cloudflare account — Kimi K2.5 & K2.6 (user secret)',
    color: '#F48120',
    placeholder: 'your-cloudflare-api-token',
    authType: 'apiKey' as const,
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    description: 'Kimi K2.6 via Fireworks AI — Zero Data Retention by default',
    cloudDescription: 'Kimi K2.6 via Fireworks AI — Zero Data Retention by default (user secret)',
    color: '#E11D48',
    placeholder: 'fw_...',
    authType: 'apiKey' as const,
  },
  {
    id: 'together',
    name: 'Together AI',
    description: 'Kimi K2.6, DeepSeek V4 Pro, Qwen 3.5 & more open models',
    cloudDescription: 'Kimi K2.6, DeepSeek V4 Pro, Qwen 3.5 & more open models (user secret)',
    color: '#0F6FFF',
    placeholder: 'tgp_v1_...',
    authType: 'apiKey' as const,
  },
  {
    id: 'helmcode',
    name: 'Helmcode',
    description: 'Private inference in the EU — GLM 5.3, DeepSeek V4 Flash, Qwen3.6, Gemma 4',
    color: '#4934E1',
    placeholder: 'your-helmcode-api-key',
    cloudDescription: 'Private inference in the EU — GLM 5.3, DeepSeek V4 Flash, Qwen3.6, Gemma 4 (BYOK)',
    authType: 'apiKey' as const,
  },
  {
    id: 'nan-builders',
    name: 'NaN Builders',
    description: 'OpenAI-compatible inference — Qwen3.6 & more (your own API key)',
    color: '#8B5CF6',
    placeholder: 'your-nan-builders-api-key',
    cloudDescription: 'OpenAI-compatible inference — Qwen3.6 & more (BYOK)',
    authType: 'apiKey' as const,
  },
  {
    id: 'teros',
    name: 'Teros',
    description: 'Teros-hosted models — Kimi K2.5 & K2.6 (no API key needed)',
    color: '#22C55E',
    placeholder: '',
    authType: 'none' as const,
    cloudOnly: true,
  },
  {
    id: 'openai-compatible',
    name: 'Custom (OpenAI-compatible)',
    description: 'Any OpenAI-compatible endpoint: Tower, LM Studio, vLLM, etc.',
    color: '#14B8A6',
    placeholder: 'https://your-server.com',
    authType: 'openai-compatible' as const,
  },
]

// ── ProviderTypeGlyph ─────────────────────────────────────────────────────────

/** The brand glyph of a provider type, a generic cloud when the type has none. */
function ProviderTypeGlyph({ type, size, color }: { type: string; size: number; color?: string }) {
  if (!hasProviderIcon(type)) return <Cloud size={size} color={color} />
  return <ProviderIcon providerType={type} size={size} color={color} />
}

// ── OAuthState ────────────────────────────────────────────────────────────────

export interface OAuthState {
  method: 'callback-url' | 'device-flow'
  authUrl: string
  verifier: string
  userCode?: string
  interval?: number
}

// ── DeviceFlowPanel ───────────────────────────────────────────────────────────

function DeviceFlowPanel({
  oauthState,
  onComplete,
  onCancel,
  completing,
}: {
  oauthState: OAuthState
  onComplete: () => void
  onCancel: () => void
  completing: boolean
}) {
  const { t } = useTranslation()
  const c = useColors()
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    if (oauthState.userCode) {
      copyToClipboard(oauthState.userCode)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  return (
    <YStack gap="$4">
      <YStack gap="$2">
        <Text fontSize="$3" fontWeight="600" color={c.text}>{t('onboarding.connectChatGPT')}</Text>
        <Text fontSize="$2" color={c.text2}>
          {t('onboarding.followStepsToAuth')}
        </Text>
      </YStack>

      {/* Step 1: Code */}
      <YStack
        backgroundColor={`${semanticColors.green}14`}
        borderRadius="$3"
        borderWidth={1}
        borderColor={`${semanticColors.green}33`}
        padding="$3"
        gap="$2"
      >
        <XStack alignItems="center" gap="$2">
          <YStack
            width={20} height={20} borderRadius={10}
            backgroundColor={`${semanticColors.green}33`}
            justifyContent="center" alignItems="center"
          >
            <Text fontSize="$1" color={semanticColors.green} fontWeight="700">1</Text>
          </YStack>
          <Text fontSize="$2" fontWeight="500" color={c.text}>{t('onboarding.yourAuthCode')}</Text>
        </XStack>
        <XStack alignItems="center" gap="$3" justifyContent="center" paddingVertical="$2">
          <Text fontSize={28} fontWeight="700" color={semanticColors.green} fontFamily="$mono" letterSpacing={4}>
            {oauthState.userCode}
          </Text>
          <Button
            size="$2"
            backgroundColor={`${semanticColors.green}1A`}
            borderColor={`${semanticColors.green}4D`}
            borderWidth={1}
            onPress={handleCopy}
            icon={copied ? <Check size={14} color={semanticColors.green} /> : <Copy size={14} color={semanticColors.green} />}
          >
            <Text fontSize="$1" color={semanticColors.green}>{copied ? t('common.copied') : t('common.copy')}</Text>
          </Button>
        </XStack>
      </YStack>

      {/* Step 2: Open URL */}
      <YStack
        backgroundColor={c.bgInner}
        borderRadius="$3" borderWidth={1} borderColor={c.border}
        padding="$3" gap="$2"
      >
        <XStack alignItems="center" gap="$2">
          <YStack
            width={20} height={20} borderRadius={10}
            backgroundColor={c.borderStrong}
            justifyContent="center" alignItems="center"
          >
            <Text fontSize="$1" color={c.text2} fontWeight="700">2</Text>
          </YStack>
          <Text fontSize="$2" fontWeight="500" color={c.text}>{t('onboarding.openAuthPage')}</Text>
        </XStack>
        <Button
          size="$3"
          backgroundColor={`${semanticColors.green}1F`}
          borderColor={`${semanticColors.green}4D`}
          borderWidth={1}
          onPress={() => openUrl(oauthState.authUrl)}
          icon={<ExternalLink size={15} color={semanticColors.green} />}
        >
          <Text color={semanticColors.green} fontSize="$2">{t('onboarding.openAuthOpenAI')}</Text>
        </Button>
        <Text fontSize="$1" color={c.text2} textAlign="center">{t('onboarding.enterCodeWhenPrompted')}</Text>
      </YStack>

      {/* Step 3: Confirm */}
      <YStack
        backgroundColor={c.bgInner}
        borderRadius="$3" borderWidth={1} borderColor={c.border}
        padding="$3" gap="$2"
      >
        <XStack alignItems="center" gap="$2">
          <YStack
            width={20} height={20} borderRadius={10}
            backgroundColor={c.borderStrong}
            justifyContent="center" alignItems="center"
          >
            <Text fontSize="$1" color={c.text2} fontWeight="700">3</Text>
          </YStack>
          <Text fontSize="$2" fontWeight="500" color={c.text}>{t('onboarding.afterApprovingClickBelow')}</Text>
        </XStack>
        <Button
          size="$3"
          backgroundColor={`${semanticColors.green}26`}
          borderColor={`${semanticColors.green}4D`}
          borderWidth={1}
          onPress={onComplete}
          disabled={completing}
          icon={completing ? <Loader2 size={16} color={semanticColors.green} /> : <Check size={16} color={semanticColors.green} />}
        >
          <Text color={semanticColors.green}>{completing ? t('onboarding.connecting') : t('onboarding.iveApprovedConnect')}</Text>
        </Button>
      </YStack>

      <XStack justifyContent="center">
        <Button size="$2" backgroundColor="transparent" onPress={onCancel} disabled={completing}>
          <Text color={c.text2} fontSize="$2">{t('common.cancel')}</Text>
        </Button>
      </XStack>
    </YStack>
  )
}

// ── CallbackUrlPanel ──────────────────────────────────────────────────────────

function CallbackUrlPanel({
  oauthState,
  onComplete,
  onCancel,
  completing,
}: {
  oauthState: OAuthState
  onComplete: (callbackUrl: string) => void
  onCancel: () => void
  completing: boolean
}) {
  const { t } = useTranslation()
  const c = useColors()
  const [callbackUrl, setCallbackUrl] = useState('')

  return (
    <YStack gap="$3">
      <Text fontSize="$2" color={c.text2}>{t('onboarding.connectClaudeOAuth')}</Text>

      <Button
        size="$3"
        backgroundColor={`${semanticColors.amber}26`}
        borderColor={`${semanticColors.amber}4D`}
        borderWidth={1}
        onPress={() => openUrl(oauthState.authUrl)}
        icon={<ExternalLink size={15} color={semanticColors.amber} />}
      >
        <Text color={semanticColors.amber}>{t('onboarding.openClaudeAuthPage')}</Text>
      </Button>

      <Text fontSize="$2" color={c.text2}>
        {t('onboarding.pasteCallbackUrl')}
      </Text>

      <Input
        size="$3"
        backgroundColor={c.bgInner}
        borderColor={c.borderStrong}
        placeholder={t('onboarding.providerStep.callbackPlaceholder')}
        value={callbackUrl}
        onChangeText={setCallbackUrl}
        fontFamily="$mono"
        fontSize="$2"
        autoCapitalize="none"
      />

      <XStack gap="$2" justifyContent="flex-end">
        <Button
          size="$3"
          backgroundColor={c.bgInner}
          onPress={onCancel}
          disabled={completing}
        >
          <Text color={c.text2}>{t('common.cancel')}</Text>
        </Button>
        <Button
          size="$3"
          backgroundColor={`${semanticColors.green}26`}
          borderColor={`${semanticColors.green}4D`}
          borderWidth={1}
          onPress={() => callbackUrl && onComplete(callbackUrl)}
          disabled={!callbackUrl || completing}
          icon={completing ? <Loader2 size={16} color={semanticColors.green} /> : <Check size={16} color={semanticColors.green} />}
        >
          <Text color={semanticColors.green}>{completing ? t('onboarding.connecting') : t('onboarding.connect')}</Text>
        </Button>
      </XStack>
    </YStack>
  )
}

// ── AddProviderForm ───────────────────────────────────────────────────────────

export interface AddProviderFormProps {
  onAdd: (type: string, name: string, apiKey: string, config?: Record<string, any>) => void
  onStartOAuth: (type: string) => void
  onCompleteOAuth: (verifier: string, callbackUrl?: string) => void
  onCancel: () => void
  adding: boolean
  completing: boolean
  oauthState: OAuthState | null
  /** If true, renders without the outer card border (for embedding in wizard) */
  embedded?: boolean
  /** Error message to display inline below the form */
  error?: string | null
}

export function AddProviderForm({
  onAdd,
  onStartOAuth,
  onCompleteOAuth,
  onCancel,
  adding,
  completing,
  oauthState,
  embedded = false,
  error,
}: AddProviderFormProps) {
  const { t } = useTranslation()
  const c = useColors()
  const edition = useEdition()
  const [selectedType, setSelectedType] = useState<string | null>(null)
  const [displayName, setDisplayName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [customModel, setCustomModel] = useState('')
  const [customEndpointModel, setCustomEndpointModel] = useState('')
  const [showExactModel, setShowExactModel] = useState(false)
  const [customHeaders, setCustomHeaders] = useState<{ key: string; value: string }[]>([])
  const [accountId, setAccountId] = useState('')
  const [showApiKey, setShowApiKey] = useState(false)

  const typeInfo = PROVIDER_TYPES.find((t) => t.id === selectedType)
  const isOAuth = typeInfo?.authType === 'oauth'
  const isUrl = typeInfo?.authType === 'url'
  const isOpenAICompatible = typeInfo?.authType === 'openai-compatible'
  const isNone = typeInfo?.authType === 'none'

  const handleSubmit = () => {
    if (!selectedType) return
    if (isNone && displayName) {
      onAdd(selectedType, displayName, '')
    } else if (isUrl && displayName && baseUrl) {
      onAdd(selectedType, displayName, '', { baseUrl })
    } else if (isOpenAICompatible && displayName && baseUrl) {
      const headers = customHeaders.reduce<Record<string, string>>((acc, h) => {
        if (h.key.trim() && h.value.trim()) acc[h.key.trim()] = h.value.trim()
        return acc
      }, {})
      const pinnedModel = showExactModel || edition === 'cloud' ? customEndpointModel.trim() : ''
      onAdd(selectedType, displayName, apiKey || '', {
        baseUrl: baseUrl.trim(),
        ...(pinnedModel ? { model: pinnedModel } : {}),
        ...(Object.keys(headers).length ? { customHeaders: headers } : {}),
      })
    } else if (displayName && apiKey) {
      let config: Record<string, any> | undefined
      if ((selectedType === 'openrouter' || selectedType === 'ollama-cloud') && customModel.trim()) {
        config = { customModel: customModel.trim() }
      }
      if (selectedType === 'cloudflare' && accountId.trim()) {
        config = { ...(config || {}), accountId: accountId.trim() }
      }
      onAdd(selectedType, displayName, apiKey, config)
    }
  }

  const containerProps = embedded
    ? {}
    : {
        backgroundColor: c.bgCard,
        borderRadius: '$4' as const,
        borderWidth: 1,
        borderColor: `${semanticColors.green}4D`,
        padding: '$4' as const,
      }

  return (
    <YStack gap="$4" {...containerProps}>
      {!embedded && (
        <XStack alignItems="center" justifyContent="space-between">
          <Text fontSize="$5" fontWeight="600" color={c.text}>{t('onboarding.addProvider.title')}</Text>
          <Button
            size="$2"
            circular
            backgroundColor="transparent"
            onPress={onCancel}
            icon={<X size={18} color={c.text2} />}
          />
        </XStack>
      )}

      {/* Inline error */}
      {error && (
        <XStack
          backgroundColor={`${semanticColors.red}1A`}
          padding="$2"
          borderRadius="$2"
          gap="$2"
          alignItems="center"
        >
          <Text fontSize="$2" color={semanticColors.red} flex={1}>{error}</Text>
        </XStack>
      )}

      {/* Provider Type Selection */}
      {!selectedType ? (
        <YStack gap="$2">
          <Text fontSize="$2" color={c.text2}>{t('onboarding.selectProviderType')}</Text>
          {/* hidden:true entries (subscription OAuth, ToS-driven) are excluded —
              existing connections keep working, new ones cannot be started */}
          {PROVIDER_TYPES.filter((type) => !type.hidden && !(type.selfHostedOnly && edition === 'cloud') && !(type.cloudOnly && edition !== 'cloud')).map((type) => (
            <XStack
              key={type.id}
              padding="$3"
              backgroundColor={c.bgInner}
              borderRadius="$3"
              borderWidth={1}
              borderColor={c.border}
              alignItems="center"
              gap="$3"
              cursor="pointer"
              hoverStyle={{ backgroundColor: c.bgCardHover }}
              pressStyle={{ opacity: 0.8 }}
              onPress={() => {
                setSelectedType(type.id)
                setDisplayName(type.name)
              }}
            >
              <YStack
                width={36} height={36} borderRadius={8}
                backgroundColor={`${type.color}15`}
                justifyContent="center" alignItems="center"
              >
                <ProviderTypeGlyph type={type.id} size={18} color={type.color} />
              </YStack>
              <YStack flex={1}>
                <Text fontSize="$3" fontWeight="500" color={c.text}>{type.name}</Text>
                <Text fontSize="$2" color={c.text2}>{edition === 'cloud' && type.cloudDescription ? t(`onboarding.providerTypes.${type.id}.cloudDescription`, { defaultValue: type.cloudDescription }) : t(`onboarding.providerTypes.${type.id}.description`, { defaultValue: type.description })}</Text>
              </YStack>
              {type.authType === 'oauth' && (
                <Text fontSize="$1" color={c.text2} opacity={0.7}>OAuth</Text>
              )}
            </XStack>
          ))}
        </YStack>
      ) : (
        <YStack gap="$3">
          {/* Selected type indicator */}
          <XStack alignItems="center" gap="$2">
            <YStack
              width={24} height={24} borderRadius={6}
              backgroundColor={`${typeInfo?.color}15`}
              justifyContent="center" alignItems="center"
            >
              <ProviderTypeGlyph type={typeInfo?.id ?? ''} size={14} color={typeInfo?.color} />
            </YStack>
            <Text fontSize="$3" color={c.text}>{typeInfo?.name}</Text>
            {!oauthState && (
              <Button size="$1" backgroundColor="transparent" onPress={() => setSelectedType(null)}>
                <Text fontSize="$1" color={semanticColors.indigo}>{t('onboarding.change')}</Text>
              </Button>
            )}
          </XStack>

          {isOAuth ? (
            oauthState ? (
              oauthState.method === 'device-flow' ? (
                <DeviceFlowPanel
                  oauthState={oauthState}
                  onComplete={() => onCompleteOAuth(oauthState.verifier)}
                  onCancel={onCancel}
                  completing={completing}
                />
              ) : (
                <CallbackUrlPanel
                  oauthState={oauthState}
                  onComplete={(url) => onCompleteOAuth(oauthState.verifier, url)}
                  onCancel={onCancel}
                  completing={completing}
                />
              )
            ) : (
              <YStack gap="$3">
                <Text fontSize="$2" color={c.text2}>
                  {typeInfo?.id === 'openai-codex-oauth'
                    ? t('onboarding.connectChatGPTOAuth')
                    : t('onboarding.connectClaudeOAuth')}
                </Text>
                <XStack gap="$2" justifyContent="flex-end">
                  <Button
                    size="$3"
                    backgroundColor={c.bgInner}
                    onPress={onCancel}
                    disabled={adding}
                  >
                    <Text color={c.text2}>{t('common.cancel')}</Text>
                  </Button>
                  <Button
                    size="$3"
                    backgroundColor={`${typeInfo?.color}20`}
                    borderColor={`${typeInfo?.color}40`}
                    borderWidth={1}
                    onPress={() => selectedType && onStartOAuth(selectedType)}
                    disabled={adding}
                    icon={
                      adding
                        ? <Loader2 size={16} color={typeInfo?.color} />
                        : <Key size={16} color={typeInfo?.color} />
                    }
                  >
                    <Text color={typeInfo?.color}>
                      {adding ? t('onboarding.starting') : t('onboarding.connectWithOAuth')}
                    </Text>
                  </Button>
                </XStack>
              </YStack>
            )
          ) : (
            <>
              {/* Display Name */}
              <YStack gap="$1">
                <Text fontSize="$2" color={c.text2}>{t('onboarding.displayName')}</Text>
                <Input
                  size="$3"
                  backgroundColor={c.bgInner}
                  borderColor={c.borderStrong}
                  placeholder={isUrl ? t('onboarding.displayNamePlaceholderUrl') : t('onboarding.displayNamePlaceholderDefault')}
                  value={displayName}
                  onChangeText={setDisplayName}
                />
              </YStack>

              {isNone ? (
                <YStack
                  backgroundColor={`${semanticColors.green}14`}
                  borderRadius="$3"
                  borderWidth={1}
                  borderColor={`${semanticColors.green}33`}
                  padding="$3"
                  gap="$2"
                >
                  <Text fontSize="$2" color={semanticColors.green} fontWeight="600">{t('onboarding.noConfigNeeded')}</Text>
                  <Text fontSize="$2" color={c.text2}>
                    {t('onboarding.noConfigNeededDescription')}
                  </Text>
                  <Text fontSize="$2" color={c.text2}>
                    {t('onboarding.noConfigNeededModels')}
                  </Text>
                </YStack>
              ) : isOpenAICompatible ? (
                <>
                  <YStack gap="$1">
                    <Text fontSize="$2" color={c.text2}>{t('onboarding.endpointUrl')}</Text>
                    <Input
                      size="$3"
                      backgroundColor={c.bgInner}
                      borderColor={c.borderStrong}
                      placeholder={t('onboarding.addProvider.urlPlaceholder')}
                      value={baseUrl}
                      onChangeText={setBaseUrl}
                      fontFamily="$mono"
                      autoCapitalize="none"
                    />
                  </YStack>

                  {edition === 'cloud' ? (
                    <YStack gap="$1">
                      <XStack alignItems="center" gap="$2">
                        <Text fontSize="$2" color={c.text2}>{t('onboarding.model')}</Text>
                        <Text fontSize="$1" color={c.text3}>({t('common.optional')})</Text>
                      </XStack>
                      <Input
                        size="$3"
                        backgroundColor={c.bgInner}
                        borderColor={c.borderStrong}
                        placeholder={t('onboarding.autoDiscoverPlaceholder')}
                        value={customEndpointModel}
                        onChangeText={setCustomEndpointModel}
                        fontFamily="$mono"
                        autoCapitalize="none"
                      />
                      <Text fontSize="$1" color={c.text3}>
                        {t('onboarding.leaveEmptyAutoDiscover')}
                      </Text>
                    </YStack>
                  ) : null}

                  <YStack gap="$1">
                    <XStack alignItems="center" gap="$2">
                      <Text fontSize="$2" color={c.text2}>{t('onboarding.apiKey')}</Text>
                      <Text fontSize="$1" color={c.text3}>({t('common.optional')})</Text>
                    </XStack>
                    <XStack gap="$2">
                      <Input
                        flex={1}
                        size="$3"
                        backgroundColor={c.bgInner}
                        borderColor={c.borderStrong}
                        placeholder={t('onboarding.addProvider.apiKeyPlaceholder')}
                        value={apiKey}
                        onChangeText={setApiKey}
                        secureTextEntry={!showApiKey}
                        fontFamily="$mono"
                      />
                      <Button
                        size="$3"
                        backgroundColor={c.bgInner}
                        onPress={() => setShowApiKey(!showApiKey)}
                        icon={showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                      />
                    </XStack>
                  </YStack>

                  <YStack gap="$2">
                    <XStack alignItems="center" justifyContent="space-between">
                      <XStack alignItems="center" gap="$2">
                        <Text fontSize="$2" color={c.text2}>{t('onboarding.customHeaders')}</Text>
                        <Text fontSize="$1" color={c.text3}>({t('common.optional')})</Text>
                      </XStack>
                      <Button
                        size="$1"
                        backgroundColor="transparent"
                        onPress={() => setCustomHeaders([...customHeaders, { key: '', value: '' }])}
                      >
                        <Text fontSize="$1" color={semanticColors.indigo}>+ Add</Text>
                      </Button>
                    </XStack>
                    {customHeaders.map((header, i) => (
                      <XStack key={i} gap="$2" alignItems="center">
                        <Input
                          flex={1}
                          size="$2"
                          backgroundColor={c.bgInner}
                          borderColor={c.borderStrong}
                          placeholder={t('onboarding.addProvider.clientIdPlaceholder')}
                          value={header.key}
                          onChangeText={(v) => {
                            const updated = [...customHeaders]
                            updated[i] = { ...updated[i], key: v }
                            setCustomHeaders(updated)
                          }}
                          fontFamily="$mono"
                          fontSize="$1"
                          autoCapitalize="none"
                        />
                        <Input
                          flex={1}
                          size="$2"
                          backgroundColor={c.bgInner}
                          borderColor={c.borderStrong}
                          placeholder={t('onboarding.addProvider.valuePlaceholder')}
                          value={header.value}
                          onChangeText={(v) => {
                            const updated = [...customHeaders]
                            updated[i] = { ...updated[i], value: v }
                            setCustomHeaders(updated)
                          }}
                          fontFamily="$mono"
                          fontSize="$1"
                          autoCapitalize="none"
                        />
                        <Button
                          size="$2"
                          circular
                          backgroundColor="transparent"
                          onPress={() => setCustomHeaders(customHeaders.filter((_, j) => j !== i))}
                          icon={<X size={12} color={c.text3} />}
                        />
                      </XStack>
                    ))}
                    {customHeaders.length === 0 && (
                      <Text fontSize="$1" color={c.text3}>
                        {t('onboarding.useForCloudflareAccess')}
                      </Text>
                    )}
                  </YStack>

                  {edition === 'cloud' ? null : <YStack gap="$1">
                    <Button
                      size="$1"
                      alignSelf="flex-start"
                      backgroundColor="transparent"
                      paddingHorizontal={0}
                      onPress={() => setShowExactModel(!showExactModel)}
                      icon={<ChevronDown size={12} color={c.text3} style={{ transform: [{ rotate: showExactModel ? '0deg' : '-90deg' }] }} />}
                      testID="endpoint-exact-model-toggle"
                    >
                      <Text fontSize="$1" color={c.text2}>{t('onboarding.endpointModels.exactToggle')}</Text>
                    </Button>
                    {showExactModel ? (
                      <YStack gap="$1">
                        <Input
                          size="$3"
                          backgroundColor={c.bgInner}
                          borderColor={c.borderStrong}
                          placeholder={t('onboarding.endpointModels.exactPlaceholder')}
                          value={customEndpointModel}
                          onChangeText={setCustomEndpointModel}
                          fontFamily="$mono"
                          autoCapitalize="none"
                          testID="endpoint-exact-model"
                        />
                        <Text fontSize="$1" color={c.text3}>{t('onboarding.endpointModels.exactHint')}</Text>
                      </YStack>
                    ) : (
                      <Text fontSize="$1" color={c.text3}>{t('onboarding.endpointModels.autoHint')}</Text>
                    )}
                  </YStack>}
                </>
              ) : isUrl ? (
                <YStack gap="$1">
                  <Text fontSize="$2" color={c.text2}>{t('onboarding.serverUrl')}</Text>
                  <Input
                    size="$3"
                    backgroundColor={c.bgInner}
                    borderColor={c.borderStrong}
                    placeholder={typeInfo ? t(`onboarding.providerTypes.${typeInfo.id}.placeholder`, { defaultValue: typeInfo.placeholder }) : undefined}
                    value={baseUrl}
                    onChangeText={setBaseUrl}
                    fontFamily="$mono"
                    autoCapitalize="none"
                  />
                  <Text fontSize="$1" color={c.text3}>
                    {t('onboarding.ollamaAutoDiscover')}
                  </Text>
                </YStack>
              ) : (
                <YStack gap="$1">
                  <Text fontSize="$2" color={c.text2}>{t('onboarding.apiKey')}</Text>
                  <XStack gap="$2">
                    <Input
                      flex={1}
                      size="$3"
                      backgroundColor={c.bgInner}
                      borderColor={c.borderStrong}
                      placeholder={typeInfo ? t(`onboarding.providerTypes.${typeInfo.id}.placeholder`, { defaultValue: typeInfo.placeholder }) : undefined}
                      value={apiKey}
                      onChangeText={setApiKey}
                      secureTextEntry={!showApiKey}
                      fontFamily="$mono"
                    />
                    <Button
                      size="$3"
                      backgroundColor={c.bgInner}
                      onPress={() => setShowApiKey(!showApiKey)}
                      icon={showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
                    />
                  </XStack>
                  <Text fontSize="$1" color={c.text3}>
                    {t('onboarding.apiKeyEncrypted')}
                  </Text>
                  {selectedType === 'cloudflare' && (
                    <YStack gap="$1" marginTop="$2">
                      <Text fontSize="$2" color={c.text2}>{t('onboarding.accountId')}</Text>
                      <Input
                        size="$3"
                        backgroundColor={c.bgInner}
                        borderColor={c.borderStrong}
                        placeholder={t('onboarding.addProvider.examplePlaceholder')}
                        value={accountId}
                        onChangeText={setAccountId}
                        fontFamily="$mono"
                        autoCapitalize="none"
                      />
                      <Text fontSize="$1" color={c.text3}>
                        {t('onboarding.accountIdHint')}
                      </Text>
                    </YStack>
                  )}
                </YStack>
              )}

              {(selectedType === 'openrouter' || selectedType === 'ollama-cloud' || selectedType === 'ollama') && (
                <YStack gap="$1">
                  <XStack alignItems="center" gap="$2">
                    <Text fontSize="$2" color={c.text2}>{t('onboarding.customModel')}</Text>
                    <Text fontSize="$1" color={c.text3}>({t('common.optional')})</Text>
                  </XStack>
                  <Input
                    size="$3"
                    backgroundColor={c.bgInner}
                    borderColor={c.borderStrong}
                    placeholder={
                      selectedType === 'openrouter' ? 'openrouter/free' :
                      selectedType === 'ollama-cloud' ? 'qwen3-coder:480b' :
                      'llama3.2:latest'
                    }
                    value={customModel}
                    onChangeText={setCustomModel}
                    fontFamily="$mono"
                    autoCapitalize="none"
                  />
                  <Text fontSize="$1" color={c.text3}>
                    {selectedType === 'openrouter'
                      ? t('onboarding.openrouterModelHint')
                      : selectedType === 'ollama-cloud'
                      ? t('onboarding.ollamaCloudModelHint')
                      : t('onboarding.ollamaLocalModelHint')}
                  </Text>
                </YStack>
              )}

              <XStack gap="$2" justifyContent="flex-end">
                <Button
                  size="$3"
                  backgroundColor={c.bgInner}
                  onPress={onCancel}
                  disabled={adding}
                >
                  <Text color={c.text2}>{t('common.cancel')}</Text>
                </Button>
                <Button
                  size="$3"
                  backgroundColor={`${semanticColors.green}26`}
                  borderColor={`${semanticColors.green}4D`}
                  borderWidth={1}
                  onPress={handleSubmit}
                  disabled={
                    !displayName ||
                    (!isNone && (isOpenAICompatible ? !baseUrl : isUrl ? !baseUrl : !apiKey)) ||
                    (selectedType === 'cloudflare' && !accountId) ||
                    adding
                  }
                  icon={
                    adding
                      ? <Loader2 size={16} color={semanticColors.green} />
                      : <Check size={16} color={semanticColors.green} />
                  }
                >
                  <Text color={semanticColors.green}>{adding ? t('onboarding.adding') : t('onboarding.addProvider.title')}</Text>
                </Button>
              </XStack>
            </>
          )}
        </YStack>
      )}
    </YStack>
  )
}
