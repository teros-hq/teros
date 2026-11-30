import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import type { MessageWithParts } from "../session/types"
import { log } from "../logger"
import { OpenAICompatibleLLMAdapter } from "./OpenAICompatibleLLMAdapter"

const userMessage = { info: { role: "user" }, parts: [{ type: "text", text: "hi" }] } as unknown as MessageWithParts

function adapterAnswering(chunks: any[]): OpenAICompatibleLLMAdapter {
  const adapter = new OpenAICompatibleLLMAdapter({ baseUrl: "https://llm.example.test/v1", model: "m", apiKey: "k" })
  ;(adapter as any).client.chat.completions.create = () => ({
    withResponse: async () => ({
      data: {
        async *[Symbol.asyncIterator]() {
          for (const c of chunks) yield c
        },
      },
      response: { headers: new Headers() },
    }),
  })
  return adapter
}

describe(`an answer with no model reply (${isCloudEdition() ? "cloud" : "self-hosted"})`, () => {
  it("self-hosted: an empty or non-streaming answer is an error the person can retry; the cloud ends the turn as origin/dev", async () => {
    const outcome = await adapterAnswering([])
      .streamMessage({ messages: [userMessage], maxTokens: 100 })
      .then((r) => r.stopReason)
      .catch((e) => e)
    if (isCloudEdition()) {
      expect(outcome).toBe("end_turn")
    } else {
      expect(outcome).toBeInstanceOf(Error)
      expect(String(outcome.technicalMessage ?? outcome.message)).toContain("no model reply")
    }
  })

  it("a normal reply still ends the turn in every edition", async () => {
    const result = await adapterAnswering([
      { id: "c1", choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null }] },
      { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]).streamMessage({ messages: [userMessage], maxTokens: 100 })
    expect(result.stopReason).toBe("end_turn")
  })

  it("the Calling endpoint log carries dev's fields on the cloud; self-hosted adds discoveredModel", async () => {
    const seen: Array<Record<string, any> | undefined> = []
    const real = log.info
    log.info = (context: string, message: string, data?: Record<string, any>) => {
      if (message === "Calling endpoint") seen.push(data)
    }
    try {
      await adapterAnswering([
        { id: "c1", choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null }] },
        { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ]).streamMessage({ messages: [userMessage], maxTokens: 100 })
    } finally {
      log.info = real
    }
    expect(seen).toHaveLength(1)
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(
      isCloudEdition()
        ? ["baseUrl", "maxTokens", "messageCount", "model", "temperature", "toolCount"]
        : ["baseUrl", "discoveredModel", "maxTokens", "messageCount", "model", "temperature", "toolCount"],
    )
  })
})
