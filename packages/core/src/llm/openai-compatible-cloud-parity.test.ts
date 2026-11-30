import { describe, expect, it } from "bun:test"
import OpenAI from "openai"
import { isCloudEdition } from "@teros/shared"
import type { MessageWithParts } from "../session/types"
import { LLMClientFactory } from "./LLMClientFactory"

function userMessage(text: string): MessageWithParts {
  return { info: { role: "user" }, parts: [{ type: "text", text }] } as unknown as MessageWithParts
}

function okStream(): AsyncIterable<any> {
  const chunks = [
    { id: "c1", choices: [{ index: 0, delta: { content: "hi" }, finish_reason: null }] },
    { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

function badRequest(): OpenAI.APIError {
  const message = "Unsupported parameter: temperature"
  return OpenAI.APIError.generate(
    400,
    { error: { message, type: "invalid_request_error", code: "400" } },
    message,
    new Headers(),
  ) as OpenAI.APIError
}

async function compatibleClient(extra: Record<string, unknown> = {}) {
  const client = await LLMClientFactory.create({
    provider: "openai-compatible",
    "openai-compatible": { baseUrl: "https://customer.example.test/v1", model: "llama-3.1-70b", apiKey: "k", ...extra },
  } as any)
  const sent: any[] = []
  let reject = false
  ;(client as any).client.chat.completions.create = (params: any) => {
    sent.push(structuredClone(params))
    return {
      withResponse: async () => {
        if (reject) throw badRequest()
        return { data: okStream(), response: { headers: new Headers() } }
      },
    }
  }
  return { client, sent, rejectAll: () => (reject = true) }
}

describe.if(isCloudEdition())("cloud: a customer's OpenAI-compatible provider sends the same requests as origin/dev", () => {
  it("temperature 0.7, max_tokens and usage in the stream when nothing is configured", async () => {
    const { client, sent } = await compatibleClient({ maxTokens: 500 })
    await client.streamMessage({ messages: [userMessage("hi")] })
    expect(sent).toHaveLength(1)
    expect(sent[0].temperature).toBe(0.7)
    expect(sent[0].max_tokens).toBe(500)
    expect(sent[0].stream_options).toEqual({ include_usage: true })
    expect(sent[0].max_completion_tokens).toBeUndefined()
  })

  it("a 400 is one request, not three, and the next turn still sends every parameter", async () => {
    const { client, sent, rejectAll } = await compatibleClient()
    rejectAll()
    await expect(client.streamMessage({ messages: [userMessage("hi")] })).rejects.toThrow()
    expect(sent).toHaveLength(1)
    const next = await compatibleClient()
    await next.client.streamMessage({ messages: [userMessage("again")] })
    expect(next.sent[0].temperature).toBe(0.7)
    expect(next.sent[0].stream_options).toEqual({ include_usage: true })
  })

  it("a temperature the customer set for the model is sent", async () => {
    const { client, sent } = await compatibleClient({ temperature: 0.2 })
    await client.streamMessage({ messages: [userMessage("hi")] })
    expect(sent[0].temperature).toBe(0.2)
  })

})
