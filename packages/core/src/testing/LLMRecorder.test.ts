/**
 * Unit — MockLLMAdapter throw-on-miss (TER-563).
 *
 * The "same number of messages" fallback returned the WRONG cassette
 * silently when the input hash did not match (misleading green: one turn
 * replayed another cassette). Now a replay miss THROWS with the hash.
 */

import { describe, expect, it } from "bun:test"
import type { StreamMessageOptions } from "../llm/ILLMClient"
import { hashInput, MockLLMAdapter, type Recording, replayKey } from "./LLMRecorder"

function msg(role: string, text: string) {
  return { info: { role }, parts: [{ type: "text", text }] }
}

function recordingFor(messages: unknown[]): Recording {
  return {
    version: "1.0",
    calls: [
      {
        // biome-ignore lint/suspicious/noExplicitAny: minimal input at the boundary
        inputHash: hashInput({ messages, tools: [] } as any),
        input: { messages: messages as unknown[] },
        events: [{ type: "text", chunk: "ok" }],
        // biome-ignore lint/suspicious/noExplicitAny: minimal fixture response
        response: { content: "ok" } as any,
        recordedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    metadata: { createdAt: "2026-01-01T00:00:00.000Z" },
  }
}

describe("MockLLMAdapter — throw-on-miss (TER-563)", () => {
  it("lanza ante un input sin cassette aunque tenga el MISMO nº de mensajes (no devuelve la equivocada)", async () => {
    // Cassette recorded for a 3-message input.
    const recording = recordingFor([msg("user", "a"), msg("assistant", "b"), msg("user", "c")])
    const mock = new MockLLMAdapter(recording)

    // DIFFERENT input, also with 3 messages: the old fallback by message
    // count would have returned the wrong cassette; now it must throw.
    const other = { messages: [msg("user", "X"), msg("assistant", "Y"), msg("user", "Z")], tools: [] }
    await expect(
      // biome-ignore lint/suspicious/noExplicitAny: minimal input at the boundary
      mock.streamMessage(other as any),
    ).rejects.toThrow(/No recorded LLM response for input hash/)
  })
})

describe("replay key", () => {
  const context = (channel: string, time: string) => ({
    info: { role: "user" },
    parts: [{ type: "text", text: `[Current Context]\n\nChannel: ${channel}\nCurrent time: ${time}`, synthetic: true, messageID: `synthetic-context-${time}` }],
  })
  const turn = (channel: string, time: string, text: string) => [context(channel, time), msg("user", text)]
  const tool = (name: string) => ({ name, description: name, input_schema: { type: "object" } })

  it("does not change when the tool catalog changes", () => {
    const messages = turn("ch_833154d14d53b324", "2023-11-14T22:13:20.000Z", "hola")
    const before = hashInput({ messages, tools: [tool("board-manager_get-task"), tool("memory_search")] } as unknown as StreamMessageOptions)
    const after = hashInput({ messages, tools: [tool("todo-list_get-day")] } as unknown as StreamMessageOptions)
    expect(after).toBe(before)
  })

  it("does not change with the channel, the clock or the public origin, and does with what the user says", () => {
    const recorded = replayKey([
      ...turn("ch_833154d14d53b324", "2023-11-14T22:13:20.000Z", "see https://teros.example.com/static/a.txt"),
    ])
    const replayed = replayKey([
      ...turn("ch_2a919e35a1c8e3b7", "2026-11-30T12:00:00.000Z", "see http://localhost:3000/static/a.txt"),
    ])
    expect(replayed).toBe(recorded)
    expect(replayKey(turn("ch_2a919e35a1c8e3b7", "2026-11-30T12:00:00.000Z", "adiós"))).not.toBe(recorded)
  })

  it("does not change with the volatile turn-context pair", () => {
    const messages = turn("ch_833154d14d53b324", "2023-11-14T22:13:20.000Z", "hola")
    const withTurnContext = [
      ...messages,
      {
        info: { role: "user" },
        parts: [
          {
            type: "text",
            text: "<context>\nCurrent time: 2026-11-30T12:00:00.000Z\n</context>",
            synthetic: true,
            messageID: "synthetic-turn-context-1700000000000",
          },
        ],
      },
      {
        info: { role: "assistant" },
        parts: [
          {
            type: "text",
            text: "I'll use this for this turn.",
            synthetic: true,
            messageID: "synthetic-turn-context-ack-1700000000000",
          },
        ],
      },
    ]
    expect(replayKey(withTurnContext)).toBe(replayKey(messages))
  })

  it("replays a cassette recorded before the turn-context pair existed", async () => {
    const recorded = turn("ch_833154d14d53b324", "2023-11-14T22:13:20.000Z", "hola")
    const mock = new MockLLMAdapter(recordingFor(recorded))
    const chunks: string[] = []
    await mock.streamMessage({
      messages: [
        ...turn("ch_00e47055e1a39135", "2026-11-30T12:00:00.000Z", "hola"),
        {
          info: { role: "user" },
          parts: [
            {
              type: "text",
              text: "<context>\nCurrent time: 2026-11-30T12:00:00.000Z\n</context>",
              synthetic: true,
              messageID: "synthetic-turn-context-1700000000000",
            },
          ],
        },
        {
          info: { role: "assistant" },
          parts: [
            {
              type: "text",
              text: "I'll use this for this turn.",
              synthetic: true,
              messageID: "synthetic-turn-context-ack-1700000000000",
            },
          ],
        },
      ],
      tools: [],
      callbacks: { onText: async (c: string) => void chunks.push(c) },
    } as unknown as StreamMessageOptions)
    expect(chunks).toEqual(["ok"])
  })

  it("keeps any other synthetic part and any non-static URL in the key", () => {
    const withNote = (note: string) =>
      replayKey([
        { info: { role: "user" }, parts: [{ type: "text", text: note, synthetic: true, messageID: "synthetic-note-1" }] },
        msg("user", "see https://example.com/a and https://example.org/a"),
      ])
    expect(withNote("remember the budget")).not.toBe(withNote("forget the budget"))
    expect(replayKey([msg("user", "https://example.com/a")])).not.toBe(replayKey([msg("user", "https://example.org/a")]))
  })

  it("replays a cassette recorded with another tool catalog", async () => {
    const messages = turn("ch_833154d14d53b324", "2023-11-14T22:13:20.000Z", "hola")
    const mock = new MockLLMAdapter(recordingFor(messages))
    const chunks: string[] = []
    await mock.streamMessage({
      messages: turn("ch_00e47055e1a39135", "2023-11-14T22:13:20.000Z", "hola"),
      tools: [tool("todo-list_get-day")],
      callbacks: { onText: async (c: string) => void chunks.push(c) },
    } as unknown as StreamMessageOptions)
    expect(chunks).toEqual(["ok"])
  })
})

describe("replaying a recorded tool call", () => {
  const messages = [msg("user", "[SYSTEM EVENT - REMINDER] daily report")]
  const recording: Recording = {
    version: "1.0",
    calls: [
      {
        inputHash: replayKey(messages),
        input: { messages },
        events: [
          {
            type: "tool_call",
            toolCall: { id: "call_1", name: "board-manager_list-projects", input: {} },
          },
        ],
        response: { stopReason: "tool_calls" } as unknown as Recording["calls"][number]["response"],
        recordedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    metadata: { createdAt: "2026-01-01T00:00:00.000Z" },
  }
  const tool = (name: string) => ({ name, description: name, input_schema: { type: "object" } })

  it("fails loudly when the agent no longer has the tool the cassette calls", async () => {
    const calls: string[] = []
    const replay = new MockLLMAdapter(recording).streamMessage({
      messages,
      tools: [tool("todo-list_get-day")],
      callbacks: { onToolCall: async (c: { name: string }) => void calls.push(c.name) },
    } as unknown as StreamMessageOptions)
    await expect(replay).rejects.toThrow(/does not have: board-manager_list-projects/)
    expect(calls).toEqual([])
  })

  it("replays the call when the agent still has the tool", async () => {
    const calls: string[] = []
    await new MockLLMAdapter(recording).streamMessage({
      messages,
      tools: [tool("board-manager_list-projects")],
      callbacks: { onToolCall: async (c: { name: string }) => void calls.push(c.name) },
    } as unknown as StreamMessageOptions)
    expect(calls).toEqual(["board-manager_list-projects"])
  })
})
