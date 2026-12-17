import { describe, expect, it } from "bun:test"
import OpenAI from "openai"
import type { MessageWithParts } from "../session/types"
import { OpenAICompatibleLLMAdapter } from "./OpenAICompatibleLLMAdapter"

function userMessage(text: string): MessageWithParts {
  return { info: { role: "user" }, parts: [{ type: "text", text }] } as unknown as MessageWithParts
}

function okStream(text = "hi"): AsyncIterable<any> {
  const chunks = [
    { id: "c1", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
    { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ]
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

function badRequest(message = "Invalid request. Check your request parameters."): OpenAI.APIError {
  return OpenAI.APIError.generate(
    400,
    { error: { message, type: "invalid_request_error", code: "400" } },
    message,
    new Headers(),
  ) as OpenAI.APIError
}

type Responder = (params: any) => Error | null

function recordRequests(adapter: OpenAICompatibleLLMAdapter, respond: Responder = () => null): any[] {
  const sent: any[] = []
  ;(adapter as any).client.chat.completions.create = (params: any) => {
    sent.push(structuredClone(params))
    return {
      withResponse: async () => {
        const err = respond(params)
        if (err) throw err
        return { data: okStream(), response: { headers: new Headers() } }
      },
    }
  }
  return sent
}

const tool = { name: "get_time", description: "time", input_schema: { type: "object", properties: {} } }

function uniqueEndpoint(): string {
  return `https://router-${crypto.randomUUID()}.example.test/v1`
}

function catalogueAdapter(actualProvider: string): OpenAICompatibleLLMAdapter {
  return new OpenAICompatibleLLMAdapter({
    baseUrl: "https://api.fireworks.ai/inference/v1",
    model: "accounts/fireworks/models/kimi-k2p6",
    apiKey: "k",
    actualProvider,
  })
}

function discoveredAdapter(baseUrl: string, extra: Record<string, unknown> = {}): OpenAICompatibleLLMAdapter {
  return new OpenAICompatibleLLMAdapter({
    baseUrl,
    model: "some-model",
    apiKey: "k",
    discoveredModel: true,
    ...extra,
  } as any)
}

describe("OpenAICompatibleLLMAdapter — catalogue and cloud providers keep today's request", () => {
  for (const provider of ["fireworks", "together", "cloudflare", "helmcode", "openai-compatible"]) {
    it(`${provider}: temperature 0.7, max_tokens, usage in the stream, tools`, async () => {
      const adapter = catalogueAdapter(provider)
      const sent = recordRequests(adapter)
      await adapter.streamMessage({ messages: [userMessage("hi")], tools: [tool] as any, maxTokens: 200 })
      expect(sent.length).toBe(1)
      expect(sent[0].temperature).toBe(0.7)
      expect(sent[0].max_tokens).toBe(200)
      expect(sent[0].max_completion_tokens).toBeUndefined()
      expect(sent[0].stream).toBe(true)
      expect(sent[0].stream_options).toEqual({ include_usage: true })
      expect(sent[0].tools.length).toBe(1)
      expect(sent[0].reasoning_effort).toBeUndefined()
    })
  }

  it("a caller temperature is sent as given", async () => {
    const adapter = catalogueAdapter("fireworks")
    const sent = recordRequests(adapter)
    await adapter.streamMessage({ messages: [userMessage("hi")], temperature: 0.2 })
    expect(sent[0].temperature).toBe(0.2)
  })

  it("the configured reasoning effort is sent", async () => {
    const adapter = new OpenAICompatibleLLMAdapter({
      baseUrl: "https://api.fireworks.ai/inference/v1",
      model: "m",
      apiKey: "k",
      actualProvider: "fireworks",
      reasoningEffort: "none",
    })
    const sent = recordRequests(adapter)
    await adapter.streamMessage({ messages: [userMessage("hi")] })
    expect(sent[0].reasoning_effort).toBe("none")
  })

  it("a 400 is thrown after one request, with no retry", async () => {
    const adapter = catalogueAdapter("fireworks")
    const sent = recordRequests(adapter, () => badRequest())
    await expect(adapter.streamMessage({ messages: [userMessage("hi")] })).rejects.toThrow(
      "Invalid request. Check your request parameters.",
    )
    expect(sent.length).toBe(1)
  })
})

describe("OpenAICompatibleLLMAdapter — a model discovered from an endpoint", () => {
  it("gets no temperature unless one is configured", async () => {
    const adapter = discoveredAdapter(uniqueEndpoint())
    const sent = recordRequests(adapter)
    await adapter.streamMessage({ messages: [userMessage("hi")], tools: [tool] as any, maxTokens: 200 })
    expect(sent.length).toBe(1)
    expect("temperature" in sent[0]).toBe(false)
    expect("top_p" in sent[0]).toBe(false)
    expect("reasoning_effort" in sent[0]).toBe(false)
    expect(sent[0].max_tokens).toBe(200)
    expect(sent[0].tools.length).toBe(1)
    expect(sent[0].stream).toBe(true)
  })

  it("sends a temperature configured for the model", async () => {
    const adapter = discoveredAdapter(uniqueEndpoint(), { temperature: 0.3 })
    const sent = recordRequests(adapter)
    await adapter.streamMessage({ messages: [userMessage("hi")] })
    expect(sent[0].temperature).toBe(0.3)
  })

  it("sends a temperature the caller sets on purpose", async () => {
    const adapter = discoveredAdapter(uniqueEndpoint())
    const sent = recordRequests(adapter)
    await adapter.streamMessage({ messages: [userMessage("hi")], temperature: 0.9 })
    expect(sent[0].temperature).toBe(0.9)
  })

  it("retries a 400 once without the optional parameters, keeping messages, tools, token limit and streaming", async () => {
    const adapter = discoveredAdapter(uniqueEndpoint(), { temperature: 0.7 })
    const sent = recordRequests(adapter, (p) => ("temperature" in p ? badRequest() : null))
    let reply = ""
    const res = await adapter.streamMessage({
      messages: [userMessage("hi")],
      tools: [tool] as any,
      maxTokens: 200,
      callbacks: { onText: (t) => void (reply += t) },
    })
    expect(res.stopReason).toBe("end_turn")
    expect(reply).toBe("hi")
    expect(sent.length).toBe(2)
    expect(sent[1].temperature).toBeUndefined()
    expect(sent[1].stream_options).toBeUndefined()
    expect(sent[1].messages).toEqual(sent[0].messages)
    expect(sent[1].tools).toEqual(sent[0].tools)
    expect(sent[1].max_tokens).toBe(200)
    expect(sent[1].stream).toBe(true)
  })

  it("remembers the omission for the next call to the same endpoint and model", async () => {
    const baseUrl = uniqueEndpoint()
    const first = discoveredAdapter(baseUrl, { temperature: 0.7 })
    recordRequests(first, (p) => ("temperature" in p ? badRequest() : null))
    await first.streamMessage({ messages: [userMessage("hi")] })

    const second = discoveredAdapter(baseUrl, { temperature: 0.7 })
    const sent = recordRequests(second, (p) => ("temperature" in p ? badRequest() : null))
    await second.streamMessage({ messages: [userMessage("again")] })
    expect(sent.length).toBe(1)
    expect(sent[0].temperature).toBeUndefined()
  })

  it("moves the token limit to max_completion_tokens when the endpoint rejects max_tokens", async () => {
    const baseUrl = uniqueEndpoint()
    const adapter = discoveredAdapter(baseUrl)
    const sent = recordRequests(adapter, (p) => ("max_tokens" in p ? badRequest() : null))
    await adapter.streamMessage({ messages: [userMessage("hi")], maxTokens: 300 })
    const last = sent[sent.length - 1]
    expect(last.max_completion_tokens).toBe(300)
    expect(last.max_tokens).toBeUndefined()

    const again = discoveredAdapter(baseUrl)
    const sentAgain = recordRequests(again, (p) => ("max_tokens" in p ? badRequest() : null))
    await again.streamMessage({ messages: [userMessage("hi")], maxTokens: 300 })
    expect(sentAgain.length).toBe(1)
    expect(sentAgain[0].max_completion_tokens).toBe(300)
  })

  it("a 400 on the bare request surfaces the endpoint's own message", async () => {
    const adapter = discoveredAdapter(uniqueEndpoint())
    const sent = recordRequests(adapter, () => badRequest("model does not support chat"))
    await expect(adapter.streamMessage({ messages: [userMessage("hi")] })).rejects.toThrow(
      "model does not support chat",
    )
    expect(sent.length).toBeLessThanOrEqual(3)
  })

  it("does not retry a context-length 400", async () => {
    const adapter = discoveredAdapter(uniqueEndpoint(), { temperature: 0.5 })
    const sent = recordRequests(adapter, () =>
      badRequest("This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens."),
    )
    await expect(adapter.streamMessage({ messages: [userMessage("hi")] })).rejects.toThrow()
    expect(sent.length).toBe(1)
  })
})

describe("OpenAICompatibleLLMAdapter — output budget", () => {
  it("a call without maxTokens sends the client's budget; a call with one sends its own", async () => {
    const adapter = new OpenAICompatibleLLMAdapter({
      baseUrl: "https://api.helmcode.com/v1",
      model: "glm-5.3",
      apiKey: "k",
      actualProvider: "helmcode",
      defaultMaxTokens: 32768,
    })
    const sent = recordRequests(adapter)
    await adapter.streamMessage({ messages: [userMessage("hi")] })
    await adapter.streamMessage({ messages: [userMessage("hi")], maxTokens: 500 })
    expect(sent[0].max_tokens).toBe(32768)
    expect(sent[1].max_tokens).toBe(500)
  })
})
