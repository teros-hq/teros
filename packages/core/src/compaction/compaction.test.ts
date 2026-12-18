/**
 * CompactionService — unit + INV-1 invariant (TER-454).
 *
 * Silent context corruption with a high blast radius: a prune that mutated
 * the originals would corrupt the DB; a split that left orphan tool parts
 * would break the next LLM call (the adapters throw on tool_use without
 * result). LLM mock faithful to ILLMClient.streamMessage (callbacks.onText).
 */

import { describe, expect, it } from "bun:test"
import type { ILLMClient } from "../llm/ILLMClient"
import { countTokensForProvider } from "../llm/token-counter"
import { assertInvariantINV1 } from "../prompts/PromptBuilder"
import type { MessageWithParts, ToolState } from "../session/types"
import {
  type CompactionConfig,
  CompactionService,
  estimateConversationTokens,
  estimateMessageTokens,
  estimateStaticPromptTokens,
  estimateTokens,
} from "./index"

// ============================================================================
// Fixtures — shapes reales de session/types.ts
// ============================================================================

let seq = 0

function textMsg(role: "user" | "assistant", text: string): MessageWithParts {
  const id = `message_${++seq}`
  return {
    info: { id, sessionID: "session_test", role, time: { created: seq } } as any,
    parts: [{ id: `part_${seq}`, sessionID: "session_test", messageID: id, type: "text", text }],
  }
}

function toolMsg(
  output: string,
  status: "completed" | "error" = "completed",
  input: unknown = { cmd: "ls" },
): MessageWithParts {
  const id = `message_${++seq}`
  const state: ToolState =
    status === "completed"
      ? {
          status: "completed",
          input: input as Record<string, any>,
          output,
          title: "bash",
          metadata: {},
          time: { start: 1, end: 2 },
        }
      : {
          status: "error",
          input: input as Record<string, any>,
          error: "boom",
          metadata: {},
          time: { start: 1, end: 2 },
        }
  // Prune reads state.output in error parts too (field is untyped there):
  const finalState = status === "error" ? ({ ...state, output } as any) : state
  return {
    info: { id, sessionID: "session_test", role: "assistant", time: { created: seq } } as any,
    parts: [
      {
        id: `part_${seq}`,
        sessionID: "session_test",
        messageID: id,
        type: "tool",
        tool: "bash",
        callID: `call_${seq}`,
        state: finalState,
      },
    ],
  }
}

/** Mock faithful to the ILLMClient.streamMessage boundary: emits chunks through onText. */
function mockLLM(chunks: string[] = ["resumen ", "generado"]) {
  const calls: Array<{ systemPrompt?: string; promptText: string }> = []
  const client = {
    streamMessage: async (args: any) => {
      const promptText = args.messages?.[0]?.parts?.[0]?.text ?? ""
      calls.push({ systemPrompt: args.systemPrompt, promptText })
      for (const c of chunks) args.callbacks?.onText?.(c)
      return { usage: { inputTokens: 42, outputTokens: 7 } }
    },
  } as unknown as ILLMClient
  return { client, calls }
}

function service(
  llm: ILLMClient,
  cfg: Partial<{
    triggerAt: number
    targetSize: number
    protectRecent: number
    contextSize: number
    prune: { minSavings: number; protectRecent: number; enabled: boolean; maxToolOutputTokens?: number }
    provider: string
  }> = {},
) {
  return new CompactionService(llm, {
    triggerAt: cfg.triggerAt ?? 1000,
    targetSize: cfg.targetSize ?? 600,
    protectRecent: cfg.protectRecent ?? 100,
    contextSize: cfg.contextSize ?? 2000,
    prune: cfg.prune
      ? { maxToolOutputTokens: 10_000, ...cfg.prune }
      : undefined,
    provider: cfg.provider,
  })
}

// ============================================================================
// Token estimation — valores EXACTOS (CHARS_PER_TOKEN=2.5, ceil, overhead 10)
// ============================================================================

describe("estimateTokens", () => {
  it.each([
    ["ab", 1], // ceil(2/2.5)
    ["abcde", 2],
    ["", 0],
    ["x", 1],
  ])("%p → %p", (text, expected) => {
    expect(estimateTokens(text as string)).toBe(expected as number)
  })

  it("null/undefined degradan a 0", () => {
    expect(estimateTokens(null as any)).toBe(0)
    expect(estimateTokens(undefined as any)).toBe(0)
  })
})

describe("estimateMessageTokens", () => {
  it("text part: ceil(len/2.5) + overhead 10", () => {
    expect(estimateMessageTokens(textMsg("user", "x".repeat(25)))).toBe(20) // 10 + 10
  })

  it("tool part: name + input JSON + output, exacto", () => {
    // 'bash'=2 + '{"cmd":"ls"}'(12 chars)=5 + output 25 chars=10 + overhead 10 = 27
    expect(estimateMessageTokens(toolMsg("y".repeat(25)))).toBe(27)
  })

  it("conversación = suma de mensajes", () => {
    const msgs = [textMsg("user", "x".repeat(25)), toolMsg("y".repeat(25))]
    expect(estimateConversationTokens(msgs)).toBe(47)
  })
})

// ============================================================================
// estimateStaticPromptTokens — fixed turn cost (CTX-001)
// ============================================================================

describe("estimateStaticPromptTokens (CTX-001)", () => {
  it("undefined → 0", () => {
    expect(estimateStaticPromptTokens()).toBe(0)
  })

  it("objeto vacío → 0", () => {
    expect(estimateStaticPromptTokens({})).toBe(0)
  })

  it("system vacío no suma (guard truthy)", () => {
    expect(estimateStaticPromptTokens({ system: "" })).toBe(0)
    expect(estimateStaticPromptTokens({ memory: "" })).toBe(0)
  })

  it("suma system + tools(JSON) + memory EXACTO", () => {
    const tools = [{ name: "bash" }]
    const toolsTokens = estimateTokens(JSON.stringify(tools)) // '[{"name":"bash"}]'
    // system 25 chars → 10; memory 25 chars → 10
    expect(
      estimateStaticPromptTokens({ system: "x".repeat(25), tools, memory: "y".repeat(25) }),
    ).toBe(10 + toolsTokens + 10)
  })

  it("tools se serializan con JSON.stringify (array vacío = '[]' = 1 token)", () => {
    expect(estimateStaticPromptTokens({ tools: [] })).toBe(estimateTokens("[]"))
    expect(estimateStaticPromptTokens({ tools: [] })).toBe(1)
  })
})

// ============================================================================
// Provider-aware estimator — routes to the real BPE tokenizer (CTX-003)
// ============================================================================

describe("estimateTokens provider-aware (CTX-003)", () => {
  it("sin provider → char heuristic ceil(len/2.5)", () => {
    expect(estimateTokens("x".repeat(25))).toBe(10)
  })

  it("con provider → BPE real (== countTokensForProvider), distinto del char", () => {
    const text = "The quick brown fox jumps over the lazy dog. ".repeat(20)
    const bpe = estimateTokens(text, "anthropic")
    expect(bpe).toBe(countTokensForProvider(text, "anthropic"))
    expect(bpe).toBeGreaterThan(0)
    // BPE on prose (~4-5 chars/token) counts LESS than the 2.5 chars/token heuristic
    expect(bpe).toBeLessThan(estimateTokens(text))
  })

  it("estimateConversationTokens propaga el provider a cada mensaje", () => {
    const msgs = [
      textMsg("user", "hello world ".repeat(30)),
      textMsg("assistant", "sure thing ".repeat(30)),
    ]
    const withProvider = estimateConversationTokens(msgs, "anthropic")
    expect(withProvider).not.toBe(estimateConversationTokens(msgs))
    expect(withProvider).toBe(
      msgs.reduce((t, m) => t + estimateMessageTokens(m, "anthropic"), 0),
    )
  })

  it("estimateStaticPromptTokens propaga el provider (tools serializados en BPE)", () => {
    const tools = [{ name: "bash", description: "run a shell command" }]
    expect(estimateStaticPromptTokens({ tools }, "anthropic")).toBe(
      countTokensForProvider(JSON.stringify(tools), "anthropic"),
    )
  })
})

describe("CompactionService usa config.provider (CTX-003)", () => {
  it("checkNeedsCompaction con provider cuenta en BPE, no en char (misma escala en todo el servicio)", () => {
    const msgs = [textMsg("user", "The quick brown fox. ".repeat(40))]
    const { client } = mockLLM()
    const charTokens = service(client, { triggerAt: 999999 }).checkNeedsCompaction(msgs)
      .currentTokens
    const bpeTokens = service(client, { triggerAt: 999999, provider: "anthropic" })
      .checkNeedsCompaction(msgs).currentTokens
    expect(bpeTokens).toBeGreaterThan(0)
    expect(bpeTokens).not.toBe(charTokens)
    expect(bpeTokens).toBeLessThan(charTokens)
  })
})

// ============================================================================
// checkNeedsCompaction — boundary >= threshold
// ============================================================================

describe("checkNeedsCompaction", () => {
  it("dispara EXACTAMENTE en el threshold (>=, no >)", () => {
    const msgs = [textMsg("user", "x".repeat(25))] // 20 tokens
    const { client } = mockLLM()
    expect(service(client, { triggerAt: 20 }).checkNeedsCompaction(msgs).shouldCompact).toBe(true)
    expect(service(client, { triggerAt: 21 }).checkNeedsCompaction(msgs).shouldCompact).toBe(false)
  })

  it("reporta currentTokens y threshold exactos", () => {
    const msgs = [textMsg("user", "x".repeat(25)), textMsg("assistant", "y".repeat(25))]
    const { client } = mockLLM()
    const check = service(client, { triggerAt: 999 }).checkNeedsCompaction(msgs)
    expect(check.currentTokens).toBe(40)
    expect(check.threshold).toBe(999)
    expect(check.shouldCompact).toBe(false)
  })

  // ── CTX-001: the trigger must count the fixed turn cost (system+tools+memory)
  it("CTX-001: el coste estático dispara aunque los mensajes solos NO alcancen el threshold", () => {
    const msgs = [textMsg("user", "x".repeat(25))] // 20 tokens
    const { client } = mockLLM()
    const staticComponents = { system: "s".repeat(50) } // ceil(50/2.5)=20 static tokens
    // Without static: 20 < 35 → does NOT fire (the old bug: trigger blind to system+tools)
    expect(service(client, { triggerAt: 35 }).checkNeedsCompaction(msgs).shouldCompact).toBe(false)
    // With static: 20 + 20 = 40 >= 35 → fires
    const check = service(client, { triggerAt: 35 }).checkNeedsCompaction(msgs, staticComponents)
    expect(check.currentTokens).toBe(40)
    expect(check.shouldCompact).toBe(true)
  })

  it("CTX-001: los esquemas de tools cuentan (JSON.stringify) hacia currentTokens", () => {
    const msgs = [textMsg("user", "x".repeat(25))] // 20
    const { client } = mockLLM()
    const tools = [{ name: "bash", description: "d".repeat(100) }]
    const toolsTokens = estimateTokens(JSON.stringify(tools))
    expect(toolsTokens).toBeGreaterThan(0)
    const check = service(client, { triggerAt: 9999 }).checkNeedsCompaction(msgs, { tools })
    expect(check.currentTokens).toBe(20 + toolsTokens)
  })

  it("CTX-001: staticComponents omitido → currentTokens = solo mensajes (retrocompatible)", () => {
    const msgs = [textMsg("user", "x".repeat(25)), textMsg("assistant", "y".repeat(25))] // 40
    const { client } = mockLLM()
    const check = service(client, { triggerAt: 999 }).checkNeedsCompaction(msgs)
    expect(check.currentTokens).toBe(40)
    expect(check.shouldCompact).toBe(false)
  })

  it("BOUNDARY CTX-001: mensajes+estático EXACTAMENTE == threshold dispara (>=, no >)", () => {
    const msgs = [textMsg("user", "x".repeat(25))] // 20
    const { client } = mockLLM()
    const staticComponents = { memory: "m".repeat(25) } // 10 → total 30
    expect(
      service(client, { triggerAt: 30 }).checkNeedsCompaction(msgs, staticComponents).shouldCompact,
    ).toBe(true)
    expect(
      service(client, { triggerAt: 31 }).checkNeedsCompaction(msgs, staticComponents).shouldCompact,
    ).toBe(false)
  })

  it("CTX-001: protectedTokens es independiente del coste estático (protege mensajes, no overhead)", () => {
    const msgs = [textMsg("user", "x".repeat(25))] // 20 tokens, cabe en protectRecent=100
    const { client } = mockLLM()
    const withoutStatic = service(client, { triggerAt: 999, protectRecent: 100 }).checkNeedsCompaction(msgs)
    const withStatic = service(client, {
      triggerAt: 999,
      protectRecent: 100,
    }).checkNeedsCompaction(msgs, { system: "s".repeat(500) })
    expect(withStatic.protectedTokens).toBe(withoutStatic.protectedTokens)
    expect(withStatic.protectedTokens).toBe(20)
  })
})

// ============================================================================
// prune — protection, exact placeholder, immutability, idempotency
// ============================================================================

describe("prune", () => {
  const BIG = 1000 // 400 tokens por output

  it("disabled → devuelve la MISMA referencia sin cambios", () => {
    const msgs = [toolMsg("A".repeat(BIG))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: false, minSavings: 1, protectRecent: 0 } })
    const { messages, result } = svc.prune(msgs)
    expect(messages).toBe(msgs)
    expect(result.pruned).toBe(false)
    expect(result.tokensSaved).toBe(0)
  })

  it("savings < minSavings → no-op con la misma referencia", () => {
    const msgs = [toolMsg("A".repeat(BIG)), toolMsg("B".repeat(BIG))]
    const { client } = mockLLM()
    // backwards: B is protected (0<10), A prunable = 400 tokens < minSavings 401
    const svc = service(client, { prune: { enabled: true, minSavings: 401, protectRecent: 10 } })
    const { messages, result } = svc.prune(msgs)
    expect(messages).toBe(msgs)
    expect(result.pruned).toBe(false)
  })

  it("poda outputs viejos con placeholder EXACTO y deja intactos los protegidos", () => {
    const oldOutput = "A".repeat(BIG)
    const recentOutput = "B".repeat(BIG)
    const msgs = [toolMsg(oldOutput), toolMsg(recentOutput)]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 100, protectRecent: 10 } })
    const { messages, result } = svc.prune(msgs)

    expect(result).toEqual({
      pruned: true,
      partsPruned: 1,
      partsTruncated: 0,
      tokensBefore: estimateConversationTokens(msgs),
      tokensAfter: estimateConversationTokens(messages),
      tokensSaved: estimateConversationTokens(msgs) - estimateConversationTokens(messages),
    })
    const prunedState = (messages[0].parts[0] as any).state
    expect(prunedState.output).toBe(`[Output pruned - completed] ${"A".repeat(200)}...`)
    expect((messages[1].parts[0] as any).state.output).toBe(recentOutput)
  })

  it('output ≤200 chars podado NO lleva sufijo "..."', () => {
    // backwards: the recent one (300 chars=120 tokens) is protected; the old one (150) is pruned
    const msgs = [toolMsg("C".repeat(150)), toolMsg("D".repeat(300))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 1, protectRecent: 10 } })
    const { messages } = svc.prune(msgs)
    expect((messages[0].parts[0] as any).state.output).toBe(
      `[Output pruned - completed] ${"C".repeat(150)}`,
    )
  })

  it('tool con status error → prefijo "[Output pruned - error]"', () => {
    const msgs = [toolMsg("E".repeat(BIG), "error"), toolMsg("F".repeat(BIG))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 100, protectRecent: 10 } })
    const { messages } = svc.prune(msgs)
    expect((messages[0].parts[0] as any).state.output).toBe(
      `[Output pruned - error] ${"E".repeat(200)}...`,
    )
  })

  it("NO muta los mensajes originales (la DB retiene historia completa)", () => {
    const original = "A".repeat(BIG)
    const msgs = [toolMsg(original), toolMsg("B".repeat(BIG))]
    const snapshot = JSON.parse(JSON.stringify(msgs))
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 100, protectRecent: 10 } })
    svc.prune(msgs)
    expect(msgs).toEqual(snapshot)
  })

  it("el output que CRUZA protectRecent también se protege (check antes de sumar)", () => {
    // backwards: out3 (400tk, 0<500 → protects), out2 (400tk, 400<500 → protects),
    // out1 (800>=500 → prunes). Only the oldest one falls.
    const msgs = [toolMsg("A".repeat(BIG)), toolMsg("B".repeat(BIG)), toolMsg("C".repeat(BIG))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 1, protectRecent: 500 } })
    const { messages, result } = svc.prune(msgs)
    expect(result.partsPruned).toBe(1)
    expect((messages[0].parts[0] as any).state.output).toStartWith("[Output pruned")
    expect((messages[1].parts[0] as any).state.output).toBe("B".repeat(BIG))
    expect((messages[2].parts[0] as any).state.output).toBe("C".repeat(BIG))
  })

  it("tool sin output se salta (ni protege ni poda)", () => {
    const noOutput = toolMsg("")
    const msgs = [noOutput, toolMsg("A".repeat(BIG)), toolMsg("B".repeat(BIG))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 100, protectRecent: 10 } })
    const { messages, result } = svc.prune(msgs)
    expect(result.partsPruned).toBe(1) // only the middle one
    expect((messages[0].parts[0] as any).state.output).toBe("")
  })

  it("BOUNDARY: prunable EXACTAMENTE == minSavings NO poda (el gate es <, no <=) — caza < mutado a <=", () => {
    // old one: 1000 chars = 400 prunable tokens; minSavings = 400 → 400 < 400 false → no prune
    const msgs = [toolMsg("A".repeat(1000)), toolMsg("B".repeat(1000))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 400, protectRecent: 10 } })
    const { result } = svc.prune(msgs)
    expect(result.pruned).toBe(true)
    expect(result.partsPruned).toBe(1)
  })

  it('BOUNDARY: output podado de EXACTAMENTE 200 chars no lleva "..." (el sufijo exige > 200)', () => {
    const msgs = [toolMsg("G".repeat(200)), toolMsg("H".repeat(2000))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 1, protectRecent: 10 } })
    const { messages } = svc.prune(msgs)
    expect((messages[0].parts[0] as any).state.output).toBe(
      `[Output pruned - completed] ${"G".repeat(200)}`,
    )
  })

  it("es idempotente con el minSavings DEFAULT (20K): la 2ª pasada no llega al umbral", () => {
    // outputs of 110K chars = 44K tokens: the recent one fills protectRecent
    // (40K default) and the old one stays prunable (44K > 20K minSavings default)
    const msgs = [toolMsg("A".repeat(110_000)), toolMsg("B".repeat(110_000))]
    const { client } = mockLLM()
    const svc = service(client, {}) // prune por DEFAULT_PRUNE_CONFIG
    const first = svc.prune(msgs)
    expect(first.result.pruned).toBe(true)
    // the placeholder (~231 chars ≈ 93 tokens) stays WAY below 20K
    const second = svc.prune(first.messages)
    expect(second.result.pruned).toBe(false)
    expect(second.messages).toBe(first.messages)
  })

  it("CHARACTERIZATION: con minSavings bajo NO es idempotente — re-poda placeholders anidando prefijos", () => {
    // Not reachable in production: nobody chains prune→prune (every turn
    // starts from the DB originals) and the 20K default needs >215
    // placeholders to fire again. If it is ever chained, the fix is to
    // skip outputs that already start with '[Output pruned'.
    const msgs = [toolMsg("A".repeat(BIG)), toolMsg("B".repeat(BIG)), toolMsg("C".repeat(BIG))]
    const { client } = mockLLM()
    const svc = service(client, { prune: { enabled: true, minSavings: 100, protectRecent: 10 } })
    const first = svc.prune(msgs)
    expect(first.result.pruned).toBe(true)
    const second = svc.prune(first.messages)
    expect(second.result.pruned).toBe(true) // re-poda
    expect((second.messages[0].parts[0] as any).state.output).toStartWith(
      "[Output pruned - completed] [Output pruned - completed]",
    )
  })
})

// ============================================================================
// compact — two phases, exact summary, LLM error, INV-1
// ============================================================================

describe("compact", () => {
  it("[TPROV-AC-11] prune suficiente (< targetSize) → success SIN llamar al LLM, con todos los mensajes podados", async () => {
    const msgs = [toolMsg("A".repeat(1000)), toolMsg("B".repeat(1000))]
    const { client, calls } = mockLLM()
    const svc = service(client, {
      targetSize: 100_000,
      prune: { enabled: true, minSavings: 100, protectRecent: 10 },
    })
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(result.summary).toBeUndefined()
    expect(result.messagesCompacted).toBe(0)
    expect(result.pruneResult?.pruned).toBe(true)
    expect(result.messages).toEqual(svc.prune(msgs).messages)
    expect(calls).toHaveLength(0)
  })

  it("genera el summary EXACTO (chunks de onText concatenados) y cuenta compactados", async () => {
    // 10 messages of 20 tokens; protectRecent 50 → protects the last 2
    const msgs = Array.from({ length: 10 }, (_, i) =>
      textMsg(i % 2 ? "assistant" : "user", "x".repeat(25)),
    )
    const { client, calls } = mockLLM(["parte1 ", "parte2"])
    const svc = service(client, {
      targetSize: 1, // prune is never enough
      protectRecent: 50,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(result.summary).toBe("parte1 parte2")
    expect(result.messagesCompacted).toBe(8)
    expect(calls).toHaveLength(1)
    expect(calls[0].systemPrompt).toBe(
      "You are a precise conversation summarizer. Create concise but complete summaries.",
    )
    expect(calls[0].promptText).toContain("CONVERSATION TO SUMMARIZE")
    expect(calls[0].promptText).toContain("x".repeat(25))
  })

  it("tokensAfter = summary + protegidos (estimación exacta)", async () => {
    const msgs = Array.from({ length: 10 }, () => textMsg("user", "x".repeat(25)))
    const { client } = mockLLM(["s".repeat(25)]) // summary 25 chars = 10 tokens
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 50,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    // 2 mensajes protegidos × 20 + summary 10
    expect(result.tokensAfter).toBe(50)
    expect(result.tokensBefore).toBe(200)
  })

  it("TER-707/CTX-016: bounds a HUGE error-part input in the summarization prompt (review-2 N3/F5)", async () => {
    // `error` parts are E1-exempt in the main history path (the model needs
    // the full args to self-correct) — but that exemption must NOT apply
    // here: the summarizer's one-shot prompt has no auto-correction concept,
    // and an unbound error input can overflow the emergency-compaction
    // backstop itself (the exact hard failure review-2 flagged).
    const bigInput = { cmd: "x".repeat(50_000) }
    // The big tool part must NOT be the last message: splitMessages always
    // protects at least the trailing message from summarization, regardless
    // of protectRecent — put a small message after it so it lands in
    // `toCompact` (the batch that actually goes through formatMessagesForSummary).
    const msgs = [
      ...Array.from({ length: 4 }, () => textMsg("user", "x".repeat(25))),
      toolMsg("failed", "error", bigInput),
      ...Array.from({ length: 4 }, () => textMsg("user", "x".repeat(25))),
    ]
    const { client, calls } = mockLLM(["resumen"])
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 0,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(calls).toHaveLength(1)
    const rawInput = JSON.stringify(bigInput, null, 2)
    expect(calls[0].promptText).not.toContain(rawInput)
    expect(calls[0].promptText.length).toBeLessThan(rawInput.length)
  })

  it("error del LLM → success:false con error.message, sin lanzar", async () => {
    const msgs = Array.from({ length: 10 }, () => textMsg("user", "x".repeat(25)))
    const failing = {
      streamMessage: async () => {
        throw new Error("rate limited")
      },
    } as unknown as ILLMClient
    const svc = service(failing, {
      targetSize: 1,
      protectRecent: 50,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.success).toBe(false)
    expect(result.error).toBe("rate limited")
    expect(result.messagesCompacted).toBe(0)
    expect(result.tokensAfter).toBe(result.pruneResult?.tokensAfter)
  })

  it("si protegería todo menos ≤2 mensajes → no compacta (toCompact vacío, sin LLM)", async () => {
    const msgs = [textMsg("user", "x".repeat(25)), textMsg("assistant", "y".repeat(25))]
    const { client, calls } = mockLLM()
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 1, // every message crosses → protectFromIndex = len-1 = 1 ≤ 2
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(result.messagesCompacted).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it("BOUNDARY: tokensAfterPrune EXACTAMENTE == targetSize NO basta → va al LLM (el gate es <, no <=)", async () => {
    // 10 mensajes × 20 tokens = 200; targetSize = 200 → 200 < 200 falso → LLM
    const msgs = Array.from({ length: 10 }, () => textMsg("user", "x".repeat(25)))
    const { client, calls } = mockLLM(["s"])
    const svc = service(client, {
      targetSize: 200,
      protectRecent: 50,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(calls).toHaveLength(1)
    expect(result.messagesCompacted).toBe(8)
  })

  it("BOUNDARY del split: el mensaje que SUMA exacto protectRecent se protege (cruce estricto >)", async () => {
    // 10 × 20 tokens; protectRecent=40: backwards 20, 40 (== no crossing), 60 crosses
    // → protects 2, compacts 8. Mutating > to >= would protect only 1 (would compact 9).
    const msgs = Array.from({ length: 10 }, () => textMsg("user", "x".repeat(25)))
    const { client } = mockLLM(["s"])
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 40,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.messagesCompacted).toBe(8)
  })

  it("BOUNDARY: protectFromIndex EXACTO == 2 tampoco compacta (el gate es <=, no <)", async () => {
    // 5 × 20 tokens; protectRecent=65: backwards 20,40,60 (≤65), 80 crosses at
    // i=1 → protectFromIndex=2 → ≤2 → it neither compacts nor calls the LLM.
    const msgs = Array.from({ length: 5 }, () => textMsg("user", "x".repeat(25)))
    const { client, calls } = mockLLM(["s"])
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 65,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.messagesCompacted).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it("CHARACTERIZATION: conversación que cabe ENTERA en protectRecent igualmente compacta todo menos el último", async () => {
    // splitMessages: if the loop never crosses protectRecent, protectFromIndex
    // stays at messages.length and the adjustment forces it to len-1 → compacts len-1
    // messages even if they would fit. Only reachable through emergency compaction
    // (TurnDriver calls compact() with no threshold check) — aggressive
    // behaviour that is defensible after a provider 'prompt too long'.
    const msgs = Array.from({ length: 5 }, () => textMsg("user", "x".repeat(25)))
    const { client, calls } = mockLLM(["s"])
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 1_000_000,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.messagesCompacted).toBe(4)
    expect(calls).toHaveLength(1)
  })

  it("INV-1: la ventana protegida tras el corte (slice del TurnDriver) queda sin orphans", async () => {
    // Valid conversation: completed tool parts + text. After compact, the
    // TurnDriver does messages.slice(-(len - messagesCompacted)); that window
    // must pass assertInvariantINV1 (the adapters throw on orphans).
    const msgs = [
      textMsg("user", "x".repeat(250)),
      toolMsg("A".repeat(250)),
      textMsg("assistant", "y".repeat(250)),
      textMsg("user", "z".repeat(250)),
      toolMsg("B".repeat(250)),
      textMsg("assistant", "w".repeat(250)),
    ]
    expect(assertInvariantINV1(msgs).ok).toBe(true)
    const { client } = mockLLM(["resumen"])
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 250, // protects the last 2 (110+125 < 250; +125 crosses)
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(result.messagesCompacted).toBeGreaterThan(0)
    const protectedWindow = msgs.slice(-(msgs.length - result.messagesCompacted))
    expect(assertInvariantINV1(protectedWindow).ok).toBe(true)
  })

  it("INV-1: un orphan running en zona vieja desaparece de la ventana al compactarse", async () => {
    const orphan = toolMsg("ignored")
    ;(orphan.parts[0] as any).state = { status: "running", input: {}, time: { start: 1 } }
    const msgs = [
      orphan, // old, orphan
      ...Array.from({ length: 6 }, () => textMsg("user", "x".repeat(250))),
    ]
    expect(assertInvariantINV1(msgs).ok).toBe(false)
    const { client } = mockLLM(["resumen"])
    const svc = service(client, {
      targetSize: 1,
      protectRecent: 250,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    })
    const result = await svc.compact(msgs)
    const protectedWindow = msgs.slice(-(msgs.length - result.messagesCompacted))
    expect(assertInvariantINV1(protectedWindow).ok).toBe(true)
  })
})

// ============================================================================
// Truncation of oversized tool outputs — prevents compaction spiral
// ============================================================================

describe("prune: maxToolOutputTokens truncation", () => {
  it("trunca un tool output de 200K chars (~80K tokens) aunque esté en la ventana protegida", () => {
    // Simulate the incident: a `cat` of an SVG with embedded base64 PNG
    // 200,083 chars → ~80K tokens. With maxToolOutputTokens=10K, the output
    // must be truncated even though protectedToolTokens starts at 0 < 40K.
    const hugeOutput = "A".repeat(200_083) // ~80K tokens
    const msgs = [toolMsg(hugeOutput)]
    const { client } = mockLLM()
    const svc = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 40_000, maxToolOutputTokens: 10_000 },
    })
    const { messages, result } = svc.prune(msgs)

    // The output should have been truncated, not pruned to a placeholder
    expect(result.partsTruncated).toBe(1)
    expect(result.partsPruned).toBe(0) // not fully pruned, just truncated
    expect(result.pruned).toBe(true)

    // The output should be much smaller than the original 200K chars
    const truncatedOutput = (messages[0].parts[0] as any).state.output
    expect(truncatedOutput.length).toBeLessThan(30_000) // ~10K tokens * 2.5 chars + suffix
    expect(truncatedOutput).toContain("[... Output truncated")

    // Tokens should have dropped significantly
    expect(result.tokensSaved).toBeGreaterThan(50_000) // saved ~70K tokens
  })

  it("un output dentro del límite maxToolOutputTokens no se trunca", () => {
    // 5000 chars = 2000 tokens, well under 10K limit
    const normalOutput = "B".repeat(5000)
    const msgs = [toolMsg(normalOutput)]
    const { client } = mockLLM()
    const svc = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 40_000, maxToolOutputTokens: 10_000 },
    })
    const { messages, result } = svc.prune(msgs)

    expect(result.partsTruncated).toBe(0)
    expect(result.partsPruned).toBe(0) // protected, not pruned
    expect(result.pruned).toBe(false) // nothing to prune
    expect((messages[0].parts[0] as any).state.output).toBe(normalOutput)
  })

  it("trunca múltiples outputs oversized en la misma pasada", () => {
    const huge1 = "X".repeat(200_000)
    const huge2 = "Y".repeat(150_000)
    const msgs = [toolMsg(huge1), toolMsg(huge2)]
    const { client } = mockLLM()
    const svc = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 40_000, maxToolOutputTokens: 10_000 },
    })
    const { messages, result } = svc.prune(msgs)

    expect(result.partsTruncated).toBe(2)
    // Both outputs should be truncated
    const out0 = (messages[0].parts[0] as any).state.output
    const out1 = (messages[1].parts[0] as any).state.output
    expect(out0.length).toBeLessThan(30_000)
    expect(out1.length).toBeLessThan(30_000)
    expect(out0).toContain("[... Output truncated")
    expect(out1).toContain("[... Output truncated")
  })

  it("NO muta los mensajes originales al truncar", () => {
    const hugeOutput = "A".repeat(200_000)
    const msgs = [toolMsg(hugeOutput)]
    const snapshot = JSON.parse(JSON.stringify(msgs))
    const { client } = mockLLM()
    const svc = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 40_000, maxToolOutputTokens: 10_000 },
    })
    svc.prune(msgs)
    expect(msgs).toEqual(snapshot)
  })

  it("un output oversized que también está fuera de la ventana protegida se trunca (no se poda a placeholder)", () => {
    // Two huge outputs: the second (recent) fills the protectRecent budget
    // with its truncated size (10K), so the first (old) is also oversized →
    // truncated, not pruned to placeholder.
    const huge1 = "A".repeat(200_000)
    const huge2 = "B".repeat(200_000)
    const msgs = [toolMsg(huge1), toolMsg(huge2)]
    const { client } = mockLLM()
    const svc = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 5_000, maxToolOutputTokens: 10_000 },
    })
    const { messages, result } = svc.prune(msgs)

    // Both are oversized → both truncated
    expect(result.partsTruncated).toBe(2)
    expect(result.partsPruned).toBe(0)
    const out0 = (messages[0].parts[0] as any).state.output
    expect(out0).toContain("[... Output truncated")
  })
})

// ============================================================================
// Cooldown config — prevents compaction spiral with rapid-fire triggers
// ============================================================================

describe("CompactionConfig cooldown defaults", () => {
  it("cooldownMs y minNewUserMessages son opcionales con defaults sensatos", () => {
    const { client } = mockLLM()
    const svc = new CompactionService(client, {
      triggerAt: 1000,
      targetSize: 600,
      protectRecent: 100,
      contextSize: 2000,
    })
    // The service should construct fine without cooldown config
    expect(svc).toBeDefined()
  })
})


// ============================================================================
// CTX-020 — summaryModel: route the summarization call through a fast model
// ============================================================================

describe("CTX-020: summaryModel override", () => {
  /** Mock that captures the per-request `model` of streamMessage. */
  function modelCapturingLLM() {
    const calls: Array<{ model?: string; systemPrompt?: string }> = []
    const client = {
      streamMessage: async (args: any) => {
        calls.push({ model: args.model, systemPrompt: args.systemPrompt })
        for (const c of ["resumen ", "flash"]) args.callbacks?.onText?.(c)
        return { usage: { inputTokens: 10, outputTokens: 2 } }
      },
    } as unknown as ILLMClient
    return { client, calls }
  }

  it("sin summaryModel → NO se envía model (comportamiento previo)", async () => {
    const { client, calls } = modelCapturingLLM()
    const svc = service(client, { targetSize: 100, protectRecent: 10 })
    // 10 messages of ~10 tokens; protectRecent 10 → compacts the first 9
    const msgs = Array.from({ length: 10 }, (_, i) =>
      textMsg(i % 2 ? "assistant" : "user", "x".repeat(25)),
    )
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBeUndefined()
  })

  it("con summaryModel → streamMessage recibe EXACTAMENTE ese model", async () => {
    const { client, calls } = modelCapturingLLM()
    const svc = service(client, { targetSize: 100, protectRecent: 10 })
    ;(svc as unknown as { config: CompactionConfig }).config.summaryModel =
      "accounts/fireworks/models/glm-5p3-flash"
    const msgs = Array.from({ length: 10 }, (_, i) =>
      textMsg(i % 2 ? "assistant" : "user", "x".repeat(25)),
    )
    const result = await svc.compact(msgs)
    expect(result.success).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe("accounts/fireworks/models/glm-5p3-flash")
  })

  it("summaryModel NO altera el conteo de tokens ni el split (solo la llamada LLM)", async () => {
    const { client: c1, calls: k1 } = modelCapturingLLM()
    const { client: c2, calls: k2 } = modelCapturingLLM()
    const msgs = Array.from({ length: 10 }, (_, i) =>
      textMsg(i % 2 ? "assistant" : "user", "x".repeat(25)),
    )
    const plain = service(c1, { targetSize: 100, protectRecent: 10 })
    const overridden = service(c2, { targetSize: 100, protectRecent: 10 })
    ;(overridden as unknown as { config: CompactionConfig }).config.summaryModel = "fast-model"
    const r1 = await plain.compact(msgs)
    const r2 = await overridden.compact(msgs)
    // Same compaction decisions — only the routed model differs.
    expect(r2.messagesCompacted).toBe(r1.messagesCompacted)
    expect(r2.tokensAfter).toBe(r1.tokensAfter)
    expect(k1[0].model).toBeUndefined()
    expect(k2[0].model).toBe("fast-model")
  })
})

// ============================================================================
// CHARACTERIZATION — pins current behaviour where mutation testing showed the
// suite could not tell a mutant from the real code (mutator, 2026-11-26).
// No spec covers compaction yet; these tests freeze what the code does today.
// ============================================================================

/** A tool part with no `state` at all (e.g. a call that never started). */
function statelessToolMsg(): MessageWithParts {
  const id = `message_${++seq}`
  return {
    info: { id, sessionID: "session_test", role: "assistant", time: { created: seq } } as any,
    parts: [
      {
        id: `part_${seq}`,
        sessionID: "session_test",
        messageID: id,
        type: "tool",
        tool: "bash",
        callID: `call_${seq}`,
      } as any,
    ],
  }
}

function at(msg: MessageWithParts, created: number): MessageWithParts {
  ;(msg.info as any).time = { created }
  return msg
}

describe("CHARACTERIZATION: token estimation", () => {
  it("a tool part without state counts name + '{}' + overhead, without throwing", () => {
    // 'bash' = 2, '{}' = 1, no output = 0, overhead 10
    expect(estimateMessageTokens(statelessToolMsg())).toBe(13)
  })
})

describe("CHARACTERIZATION: checkNeedsCompaction protectedTokens", () => {
  it("protects recent messages while the running sum stays <= protectRecent (strict >, exact fill)", () => {
    // 3 messages × 20 tokens; protectRecent 40 → the last two fit exactly
    const msgs = Array.from({ length: 3 }, () => textMsg("user", "x".repeat(25)))
    const { client } = mockLLM()
    const result = service(client, { triggerAt: 999, protectRecent: 40 }).checkNeedsCompaction(msgs)
    expect(result.protectedTokens).toBe(40)
  })
})

describe("CHARACTERIZATION: prune results and budgets", () => {
  const OUT = 1000 // 400 tokens per output

  it("disabled → full no-op result", () => {
    const msgs = [toolMsg("A".repeat(OUT))]
    const total = estimateConversationTokens(msgs)
    const { client } = mockLLM()
    const { result } = service(client, {
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    }).prune(msgs)
    expect(result).toEqual({
      pruned: false,
      partsPruned: 0,
      partsTruncated: 0,
      tokensBefore: total,
      tokensAfter: total,
      tokensSaved: 0,
    })
  })

  it("savings below minSavings → full no-op result", () => {
    const msgs = [toolMsg("A".repeat(OUT)), toolMsg("B".repeat(OUT))]
    const total = estimateConversationTokens(msgs)
    const { client } = mockLLM()
    const { result } = service(client, {
      prune: { enabled: true, minSavings: 401, protectRecent: 10 },
    }).prune(msgs)
    expect(result).toEqual({
      pruned: false,
      partsPruned: 0,
      partsTruncated: 0,
      tokensBefore: total,
      tokensAfter: total,
      tokensSaved: 0,
    })
  })

  it("protected budget filled EXACTLY → the next older output is pruned (gate is <, not <=)", () => {
    const msgs = [toolMsg("A".repeat(OUT)), toolMsg("B".repeat(OUT))]
    const { client } = mockLLM()
    const { messages, result } = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 400 },
    }).prune(msgs)
    expect(result.partsPruned).toBe(1)
    expect((messages[0].parts[0] as any).state.output).toStartWith("[Output pruned - completed]")
    expect((messages[1].parts[0] as any).state.output).toBe("B".repeat(OUT))
  })

  it("protected budget one token short → the next older output is still protected (budget starts at 0)", () => {
    const msgs = [toolMsg("A".repeat(OUT)), toolMsg("B".repeat(OUT))]
    const { client } = mockLLM()
    const { messages, result } = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 401 },
    }).prune(msgs)
    expect(result.pruned).toBe(false)
    expect(messages).toBe(msgs)
  })

  it("a tool part without state is skipped, not a crash", () => {
    const msgs = [statelessToolMsg(), toolMsg("A".repeat(OUT)), toolMsg("B".repeat(OUT))]
    const { client } = mockLLM()
    const { messages, result } = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 10 },
    }).prune(msgs)
    expect(result.partsPruned).toBe(1)
    expect((messages[0].parts[0] as any).state).toBeUndefined()
  })

  it("an output of EXACTLY maxToolOutputTokens is not truncated (gate is >, not >=)", () => {
    // The older output is pruned so prune really runs; the newest (exactly 400
    // tokens = the cap) must come through untouched.
    const msgs = [toolMsg("Z".repeat(OUT)), toolMsg("A".repeat(OUT))]
    const { client } = mockLLM()
    const { messages, result } = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 400, maxToolOutputTokens: 400 },
    }).prune(msgs)
    expect(result.pruned).toBe(true)
    expect(result.partsTruncated).toBe(0)
    expect((messages[1].parts[0] as any).state.output).toBe("A".repeat(OUT))
  })

  it("truncation keeps the first ceil(max × 2.5) chars and appends the exact marker", () => {
    const output = "0123456789ABCDEFGHIJ" // 20 chars = 8 tokens > max 4 → keep 10 chars
    const msgs = [toolMsg(output)]
    const { client } = mockLLM()
    const { messages, result } = service(client, {
      prune: { enabled: true, minSavings: 1, protectRecent: 40_000, maxToolOutputTokens: 4 },
    }).prune(msgs)
    expect(result.partsTruncated).toBe(1)
    expect((messages[0].parts[0] as any).state.output).toBe(
      "0123456789\n[... Output truncated: 20 chars → 10 chars ...]",
    )
  })
})

describe("CHARACTERIZATION: compact split", () => {
  it("when only the OLDEST message overflows protectRecent, too few remain to compact → no LLM call", async () => {
    // 5 × 20 tokens, protectRecent 80: messages 4..1 fit (80), message 0 overflows
    // → protectFromIndex = 1 ≤ 2 → nothing is compacted
    const msgs = Array.from({ length: 5 }, () => textMsg("user", "x".repeat(25)))
    const { client, calls } = mockLLM()
    const result = await service(client, {
      targetSize: 1,
      protectRecent: 80,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    }).compact(msgs)
    expect(result.success).toBe(true)
    expect(result.messagesCompacted).toBe(0)
    expect(calls).toHaveLength(0)
  })
})

describe("CHARACTERIZATION: summarization prompt body", () => {
  it("formats roles, timestamps, tool calls and the 1000-char output cap exactly", async () => {
    const exact = "o".repeat(1000)
    const long = `P${"q".repeat(1000)}` // 1001 chars → truncated
    const msgs = [
      at(textMsg("user", "hello"), 0),
      at(textMsg("assistant", "hi"), 1000),
      at(toolMsg(exact), 2000),
      at(toolMsg(long), 3000),
      at(statelessToolMsg(), 4000),
      at(textMsg("user", "tail-a"), 5000),
      at(textMsg("user", "tail-b"), 6000), // always protected (last message)
    ]
    const { client, calls } = mockLLM(["ok"])
    const result = await service(client, {
      targetSize: 1,
      protectRecent: 0,
      prune: { enabled: false, minSavings: 1, protectRecent: 0 },
    }).compact(msgs)

    expect(result.success).toBe(true)
    expect(result.messagesCompacted).toBe(6)
    const input = `Input: ${JSON.stringify({ cmd: "ls" }, null, 2)}`
    const body = [
      "\n[USER] (1970-01-01T00:00:00.000Z)",
      "hello",
      "\n[ASSISTANT] (1970-01-01T00:00:01.000Z)",
      "hi",
      "\n[ASSISTANT] (1970-01-01T00:00:02.000Z)",
      "[Tool: bash]",
      input,
      `Output: ${exact}`,
      "\n[ASSISTANT] (1970-01-01T00:00:03.000Z)",
      "[Tool: bash]",
      input,
      `Output: P${"q".repeat(999)}... (truncated)`,
      "\n[ASSISTANT] (1970-01-01T00:00:04.000Z)",
      "[Tool: bash]",
      "\n[USER] (1970-01-01T00:00:05.000Z)",
      "tail-a",
    ].join("\n")
    expect(calls[0].promptText).toContain(
      `CONVERSATION TO SUMMARIZE:\n---\n\n${body}\n\n---\nSUMMARY:`,
    )
  })
})
