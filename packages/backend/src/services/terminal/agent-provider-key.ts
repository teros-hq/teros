import { isRemovedProviderType, removedProviderMessage } from "@teros/shared"
import type { ProviderService } from "../provider-service"

/**
 * Session environment for the one provider pinned on an agent.
 * No scan of the owner's other providers, no env vars, no files, no system secrets.
 *
 * @spec PCRED-REQ-2
 * @spec PCRED-REQ-3
 */

type Providers = Pick<ProviderService, "listUserProviders" | "getProviderSecrets">

const MINIMAX_ANTHROPIC_URL = "https://api.minimax.io/anthropic"
const OPENAI_URL = "https://api.openai.com/v1"

/** Provider types a generic agent session can map onto standard variables. */
export const SESSION_PROVIDER_TYPES = ["anthropic", "minimax", "openai", "openai-compatible"] as const

interface ProviderModelLike {
  modelId?: string
  modelString?: string
}

interface ProviderLike {
  providerId: string
  providerType: string
  status?: string
  displayName?: string
  defaultModelId?: string
  config?: { baseUrl?: string; model?: string }
  models?: ProviderModelLike[]
}

const active = (p: ProviderLike) => (p.status ?? "active") === "active"

/** Raised when the pinned provider cannot supply a session key. Never falls through to another provider. */
export class ProviderKeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ProviderKeyError"
  }
}

async function keyOf(providers: Providers, ownerId: string, provider: ProviderLike): Promise<string | null> {
  if (isRemovedProviderType(provider.providerType)) return null
  const secrets = await providers.getProviderSecrets(ownerId, provider.providerId)
  return secrets?.apiKey || null
}

function modelNames(provider: ProviderLike): string[] {
  const named = (m: ProviderModelLike) => m.modelString ?? m.modelId ?? ""
  const models = provider.models ?? []
  const byDefault = models.find((m) => m.modelId === provider.defaultModelId)
  const first = byDefault ? named(byDefault) : provider.config?.model
  const all = [first, ...models.map(named)].filter((m): m is string => !!m && /^[\w.:/@-]+$/.test(m))
  return [...new Set(all)]
}

function envOf(provider: ProviderLike, key: string): Record<string, string> {
  if (provider.providerType === "anthropic") return { ANTHROPIC_API_KEY: key }
  if (provider.providerType === "minimax") {
    return { ANTHROPIC_BASE_URL: MINIMAX_ANTHROPIC_URL, ANTHROPIC_AUTH_TOKEN: key }
  }
  const models = modelNames(provider)
  return {
    OPENAI_BASE_URL: provider.config?.baseUrl ?? OPENAI_URL,
    OPENAI_API_KEY: key,
    ...(models.length ? { TEROS_MODELS: models.join(" ") } : {}),
  }
}

export interface PinnedProviderEnvOptions {
  /** Types this caller can use. Anything else fails. */
  allowedTypes: readonly string[]
  /** Used when `providerId` is empty. */
  missingProviderMessage: string
}

/**
 * Environment for exactly one provider record of `ownerId`.
 * Throws {@link ProviderKeyError} when that provider cannot be used.
 * Does not look at any other provider.
 *
 * @spec PCRED-REQ-2
 */
export async function envForPinnedProvider(
  providers: Providers | null | undefined,
  ownerId: string,
  providerId: string | null | undefined,
  options: PinnedProviderEnvOptions,
): Promise<Record<string, string>> {
  if (!providers || !ownerId || !providerId) {
    throw new ProviderKeyError(options.missingProviderMessage)
  }
  const list = (await providers.listUserProviders(ownerId)) as unknown as ProviderLike[]
  const provider = list.find((p) => p.providerId === providerId)
  if (!provider || !active(provider)) {
    throw new ProviderKeyError(
      `Provider ${providerId} is not an active provider of this workspace owner. Pin a provider that has an API key stored in Teros.`,
    )
  }
  if (isRemovedProviderType(provider.providerType)) {
    throw new ProviderKeyError(removedProviderMessage(provider.providerType))
  }
  if (!options.allowedTypes.includes(provider.providerType)) {
    throw new ProviderKeyError(
      `Provider ${providerId} (${provider.providerType}) cannot supply a session key. Pin a ${options.allowedTypes.join(" or ")} provider with an API key.`,
    )
  }
  const key = await keyOf(providers, ownerId, provider)
  if (!key) {
    const name = provider.displayName || providerId
    throw new ProviderKeyError(
      `Provider ${name} has no API key stored. Add the key on that provider. Teros does not read keys from the environment, from files, or from another provider.`,
    )
  }
  return envOf(provider, key)
}

/**
 * API keys of the owner's providers, for redacting terminal output.
 * This does not choose a key to inject, and it never decrypts a removed subscription provider.
 *
 * @spec PCRED-REQ-5
 */
export async function apiKeysForRedaction(
  providers: Providers | null | undefined,
  ownerId: string,
): Promise<string[]> {
  if (!providers || !ownerId) return []
  const list = (await providers.listUserProviders(ownerId)) as unknown as ProviderLike[]
  const keys: string[] = []
  for (const provider of list) {
    if (isRemovedProviderType(provider.providerType)) continue
    const key = await keyOf(providers, ownerId, provider)
    if (key) keys.push(key)
  }
  return keys
}
