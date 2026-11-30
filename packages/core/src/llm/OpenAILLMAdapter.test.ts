/**
 * Contract tests for OpenAILLMAdapter usage + cache extraction (TER-615 / GAP 4).
 *
 * Two coupled defects this file pins:
 *  1. The adapter streamed with `stream: true` but WITHOUT
 *     `stream_options: { include_usage: true }`, so OpenAI never sent the final
 *     usage chunk → the turn recorded 0 tokens / $0 (same class as the
 *     OpenAI-compatible fix 63e1f031).
 *  2. Per the OpenAI streaming spec the usage chunk has an EMPTY `choices`
 *     array, so it must be read BEFORE the `if (!choice) continue` guard, and
 *     `prompt_tokens_details.cached_tokens` mapped to `cacheReadInputTokens`.
 *
 * Fidelity: the mock emits usage EXACTLY as OpenAI does — on a separate final
 * chunk with `choices: []` (a mock that pigg-backs usage on a choice-bearing
 * chunk would hide the choice-guard bug).
 */

import { describe, expect, it } from "bun:test"
import type { MessageWithParts } from "../session/types"
import { OpenAILLMAdapter } from "./OpenAILLMAdapter"

function makeAdapter(): OpenAILLMAdapter {
  return new OpenAILLMAdapter({ apiKey: "test-key", model: "gpt-4o" })
}

function userMessage(text: string): MessageWithParts {
  return { info: { role: "user" }, parts: [{ type: "text", text }] } as unknown as MessageWithParts
}

/** Minimal async-iterable stream of OpenAI-shaped chunks. */
function streamOf(chunks: any[]): AsyncIterable<any> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

/** Content chunk (carries a choice). */
const CONTENT = { choices: [{ index: 0, delta: { content: "hola" }, finish_reason: null }] }
/** Finish chunk (carries a choice with finish_reason, empty delta). */
const FINISH = { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }

describe("OpenAILLMAdapter — usage + cache extraction (GAP 4)", () => {
  it("asks for stream_options.include_usage — else the turn records 0 tokens", async () => {
    const adapter = makeAdapter()
    let captured: any
    ;(adapter as any).client.chat.completions.create = (params: any) => {
      captured = params
      return streamOf([
        CONTENT,
        FINISH,
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } },
      ])
    }

    const res = await adapter.streamMessage({ messages: [userMessage("hi")], callbacks: {} })

    expect(captured.stream).toBe(true)
    expect(captured.stream_options).toEqual({ include_usage: true })
    // Read from the EMPTY-choices final chunk (proves usage is read before the
    // `if (!choice) continue` guard).
    expect(res.usage?.inputTokens).toBe(100)
    expect(res.usage?.outputTokens).toBe(20)
  })

  it("maps prompt_tokens_details.cached_tokens → cacheReadInputTokens", async () => {
    const adapter = makeAdapter()
    ;(adapter as any).client.chat.completions.create = () =>
      streamOf([
        CONTENT,
        FINISH,
        {
          choices: [],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 20,
            prompt_tokens_details: { cached_tokens: 30 },
          },
        },
      ])

    const res = await adapter.streamMessage({ messages: [userMessage("hi")], callbacks: {} })

    // prompt_tokens 100 includes 30 cached → inputTokens is the non-cached 70
    // (A2.1); the two reconstruct the 100-token prompt so cost isn't
    // double-charged. Mutation: drop uncachedInputTokens → inputTokens 100 → red.
    expect(res.usage?.inputTokens).toBe(70)
    expect(res.usage?.cacheReadInputTokens).toBe(30)
    expect((res.usage?.inputTokens ?? 0) + (res.usage?.cacheReadInputTokens ?? 0)).toBe(100)
  })

  it("omits cacheReadInputTokens when the provider reports no cache hit (honest, no 0)", async () => {
    const adapter = makeAdapter()
    ;(adapter as any).client.chat.completions.create = () =>
      streamOf([
        CONTENT,
        FINISH,
        { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } },
      ])

    const res = await adapter.streamMessage({ messages: [userMessage("hi")], callbacks: {} })

    expect(res.usage).not.toHaveProperty("cacheReadInputTokens")
  })
})


/**
 * End-to-end parameter contract of `streamMessage`: the capability plan must
 * reach `chat.completions.create` intact. These pin the payload the adapter
 * ACTUALLY sends, which is what broke on 2026-11-14 (the pure builder is
 * covered separately in openai-model-capabilities.test.ts).
 */
describe("OpenAILLMAdapter — per-model parameters reach create()", () => {
  const TOOLS = [
    { name: "read_file", description: "read", input_schema: { type: "object", properties: {} } },
  ]

  async function capture(model: string, hasTools = false, temperature?: number) {
    const adapter = new OpenAILLMAdapter({ apiKey: "test-key", model })
    let captured: any
    ;(adapter as any).client.chat.completions.create = (params: any) => {
      captured = params
      return streamOf([CONTENT, FINISH])
    }
    await adapter.streamMessage({
      messages: [userMessage("hi")],
      tools: hasTools ? (TOOLS as any) : undefined,
      temperature,
      callbacks: {},
    })
    return captured
  }

  it("o3: max_completion_tokens, no temperature", async () => {
    const p = await capture("o3")
    expect(p.max_completion_tokens).toBe(8192)
    expect(p.max_tokens).toBeUndefined()
    expect("temperature" in p).toBe(false)
  })

  it("gpt-4.1: max_completion_tokens + temperature 0.7, no reasoning_effort", async () => {
    const p = await capture("gpt-4.1", true)
    expect(p.max_completion_tokens).toBe(8192)
    expect(p.max_tokens).toBeUndefined()
    expect(p.temperature).toBe(0.7)
    expect("reasoning_effort" in p).toBe(false)
  })

  it("gpt-5.4-nano: temperature kept, tools accepted as-is", async () => {
    const p = await capture("gpt-5.4-nano", true)
    expect(p.temperature).toBe(0.7)
    expect(p.max_completion_tokens).toBe(8192)
    expect("reasoning_effort" in p).toBe(false)
  })

  it("gpt-5.5: no temperature, tools without reasoning_effort", async () => {
    const p = await capture("gpt-5.5", true)
    expect("temperature" in p).toBe(false)
    expect("reasoning_effort" in p).toBe(false)
    expect(p.tools).toBeDefined()
  })

  it("gpt-6-sol: no temperature, reasoning_effort none with tools", async () => {
    const p = await capture("gpt-6-sol", true)
    expect("temperature" in p).toBe(false)
    expect(p.reasoning_effort).toBe("none")
    expect(p.max_completion_tokens).toBe(8192)
  })

  it("gpt-6-astra with tools: clear LLMError, no request sent", async () => {
    const adapter = new OpenAILLMAdapter({ apiKey: "test-key", model: "gpt-6-astra" })
    let called = false
    ;(adapter as any).client.chat.completions.create = () => {
      called = true
      return streamOf([CONTENT, FINISH])
    }
    await expect(
      adapter.streamMessage({
        messages: [userMessage("hi")],
        tools: TOOLS as any,
        callbacks: {},
      }),
    ).rejects.toThrow(/\/v1\/responses/)
    expect(called).toBe(false)
  })

  it("retries once without temperature when the provider rejects 0.7", async () => {
    const adapter = new OpenAILLMAdapter({ apiKey: "test-key", model: "a-model-we-never-saw" })
    const seen: any[] = []
    ;(adapter as any).client.chat.completions.create = async (params: any) => {
      seen.push({ ...params })
      if (seen.length === 1) {
        const err: any = new Error(
          "Unsupported value: 'temperature' does not support 0.7 with this model. Only the default (1) value is supported.",
        )
        err.status = 400
        throw err
      }
      return streamOf([CONTENT, FINISH])
    }

    await adapter.streamMessage({ messages: [userMessage("hi")], callbacks: {} })

    expect(seen).toHaveLength(2)
    expect(seen[0].temperature).toBe(0.7)
    expect("temperature" in seen[1]).toBe(false)
    expect(seen[1].max_completion_tokens).toBe(8192)
  })

  it("does not retry on a 400 it cannot diagnose", async () => {
    const adapter = new OpenAILLMAdapter({ apiKey: "test-key", model: "gpt-4.1" })
    let calls = 0
    ;(adapter as any).client.chat.completions.create = async () => {
      calls++
      const err: any = new Error("Something entirely new broke")
      err.status = 400
      throw err
    }
    await expect(
      adapter.streamMessage({ messages: [userMessage("hi")], callbacks: {} }),
    ).rejects.toBeDefined()
    expect(calls).toBe(1)
  })
})
