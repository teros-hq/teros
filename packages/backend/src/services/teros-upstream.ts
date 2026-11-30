import type { SecretsManager } from "../secrets/secrets-manager"
import type { TerosLane, TerosReasoningEffort, TerosSize, TerosSizesConfig, TerosUpstream } from "../models/providers/teros"

export interface ResolvedTerosRoute {
  size: TerosSize
  lane: TerosLane
  upstream: TerosUpstream
  baseUrl: string
  apiKey: string
  modelString: string
  reasoningEffort: TerosReasoningEffort
  family: string
  vision: boolean
  actualProvider: TerosUpstream
}

export type TerosSecrets = Pick<SecretsManager, "system">

export interface ResolveTerosRouteInput {
  size: TerosSize
  lane: TerosLane
  config: TerosSizesConfig
  secrets: TerosSecrets
}

export function resolveTerosRoute(_input: ResolveTerosRouteInput): ResolvedTerosRoute | null {
  return null
}

export function resolveTerosFailoverRoute(_input: ResolveTerosRouteInput): ResolvedTerosRoute | null {
  return null
}
