import type { ILLMClient, LLMResponse, StreamMessageOptions } from "@teros/core"
import type { TerosLane, TerosSize, TerosSizesConfig } from "../models/providers/teros"
import type { ResolvedTerosRoute, TerosSecrets } from "./teros-upstream"

const UNAVAILABLE = "The Teros provider is not available in this edition."

export interface TerosRouterOptions {
  size: TerosSize
  config: TerosSizesConfig
  secrets: TerosSecrets
  maxTokens?: number
  leg?: "primary" | "failover"
  resolveRoute?: (size: TerosSize, lane: TerosLane) => ResolvedTerosRoute | null
  [key: string]: unknown
}

export class TerosRouterClient implements ILLMClient {
  constructor(_opts: TerosRouterOptions) {}

  primaryRoute(_lane: TerosLane): ResolvedTerosRoute | null {
    return null
  }

  streamMessage(_options: StreamMessageOptions): Promise<LLMResponse> {
    return Promise.reject(new Error(UNAVAILABLE))
  }

  getProviderInfo() {
    return {
      name: "teros",
      model: "",
      capabilities: { streaming: false, tools: false, thinking: false, vision: false },
    }
  }
}

export class TerosLaneClient implements ILLMClient {
  constructor(
    _byLane: Record<TerosLane, ILLMClient>,
    private readonly info: ILLMClient,
  ) {}

  streamMessage(_options: StreamMessageOptions): Promise<LLMResponse> {
    return Promise.reject(new Error(UNAVAILABLE))
  }

  getProviderInfo() {
    return this.info.getProviderInfo()
  }
}
