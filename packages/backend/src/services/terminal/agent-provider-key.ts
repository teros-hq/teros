import type { ProviderService } from "../provider-service"

type Providers = Pick<ProviderService, "listUserProviders" | "getProviderSecrets">

const MINIMAX_ANTHROPIC_URL = "https://api.minimax.io/anthropic"
const ANTHROPIC_COMPATIBLE = ["anthropic", "minimax"]
const OPENAI_COMPATIBLE = ["openai-compatible", "openai"]
const OPENAI_URL = "https://api.openai.com/v1"

interface ProviderModelLike {
  modelId?: string
  modelString?: string
}

interface ProviderLike {
  providerId: string
  providerType: string
  status?: string
  isDefault?: boolean
  defaultModelId?: string
  config?: { baseUrl?: string; model?: string }
  models?: ProviderModelLike[]
}

const active = (p: ProviderLike) => (p.status ?? "active") === "active"

async function keyOf(providers: Providers, ownerId: string, provider: ProviderLike): Promise<string | null> {
  const secrets = await providers.getProviderSecrets(ownerId, provider.providerId)
  return secrets?.apiKey || null
}

async function anthropicEnv(
  providers: Providers,
  ownerId: string,
  list: ProviderLike[],
): Promise<Record<string, string>> {
  for (const type of ANTHROPIC_COMPATIBLE) {
    const provider = list.find((p) => p.providerType === type && active(p))
    if (!provider) continue
    const key = await keyOf(providers, ownerId, provider)
    if (!key) continue
    return type === "minimax"
      ? { ANTHROPIC_BASE_URL: MINIMAX_ANTHROPIC_URL, ANTHROPIC_AUTH_TOKEN: key }
      : { ANTHROPIC_API_KEY: key }
  }
  return {}
}

function modelNames(provider: ProviderLike): string[] {
  const named = (m: ProviderModelLike) => m.modelString ?? m.modelId ?? ""
  const models = provider.models ?? []
  const byDefault = models.find((m) => m.modelId === provider.defaultModelId)
  const first = byDefault ? named(byDefault) : provider.config?.model
  const all = [first, ...models.map(named)].filter((m): m is string => !!m && /^[\w.:/@-]+$/.test(m))
  return [...new Set(all)]
}

async function openAiEnv(
  providers: Providers,
  ownerId: string,
  list: ProviderLike[],
): Promise<Record<string, string>> {
  const candidates = list
    .filter((p) => OPENAI_COMPATIBLE.includes(p.providerType) && active(p))
    .sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault))
  for (const provider of candidates) {
    const key = await keyOf(providers, ownerId, provider)
    if (!key) continue
    const models = modelNames(provider)
    return {
      OPENAI_BASE_URL: provider.config?.baseUrl ?? OPENAI_URL,
      OPENAI_API_KEY: key,
      ...(models.length ? { TEROS_MODELS: models.join(" ") } : {}),
    }
  }
  return {}
}

export async function agentSessionEnv(
  providers: Providers | null | undefined,
  ownerId: string,
): Promise<Record<string, string> | null> {
  if (!providers || !ownerId) return null
  const list = (await providers.listUserProviders(ownerId)) as unknown as ProviderLike[]
  const env = {
    ...(await anthropicEnv(providers, ownerId, list)),
    ...(await openAiEnv(providers, ownerId, list)),
  }
  return Object.keys(env).length ? env : null
}
