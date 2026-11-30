import type { ILLMClient, LLMResponse, StreamMessageOptions } from "@teros/core"

export type TerosFallbackMode = "off" | "on-error" | "cutover"

export function normalizeFallbackMode(_raw: unknown): TerosFallbackMode {
  return "off"
}

export class TerosFallbackClient implements ILLMClient {
  constructor(
    private readonly primary: ILLMClient,
    ..._rest: unknown[]
  ) {}

  streamMessage(options: StreamMessageOptions): Promise<LLMResponse> {
    return this.primary.streamMessage(options)
  }

  getProviderInfo() {
    return this.primary.getProviderInfo()
  }
}
