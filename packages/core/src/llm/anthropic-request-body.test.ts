/**
 * Request-body contract for both Anthropic adapters: what is ADVERTISED
 * (getProviderInfo().thinking) must match what is SENT. Inspects the real
 * object handed to `client.messages.stream` — no network.
 */
import { describe, expect, it } from 'bun:test'
import { AnthropicLLMAdapter } from './AnthropicLLMAdapter'
import { AnthropicOAuthAdapter } from './AnthropicOAuthAdapter'
import { resolveThinking } from './anthropic-thinking'
import type { StreamMessageOptions } from './ILLMClient'
import type { MessageWithParts } from '../session/types'

const userMsg = (text: string): MessageWithParts =>
  ({ info: { role: 'user' }, parts: [{ type: 'text', text }] }) as unknown as MessageWithParts

const finalMessage = {
  content: [{ type: 'text', text: 'ok' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 1, output_tokens: 1 },
  model: 'm',
}

function fakeClient(sink: Array<Record<string, unknown>>) {
  return {
    messages: {
      stream: async (body: Record<string, unknown>) => {
        sink.push(JSON.parse(JSON.stringify(body)))
        return {
          controller: { abort() {} },
          async *[Symbol.asyncIterator]() {},
          finalMessage: async () => finalMessage,
        }
      },
    },
  }
}

type Kind = 'api' | 'oauth'
function build(kind: Kind, cfg: { defaultThinkingBudgetTokens?: number; defaultMaxTokens?: number } = {}) {
  const sink: Array<Record<string, unknown>> = []
  if (kind === 'api') {
    const a = new AnthropicLLMAdapter({ apiKey: 'k', model: 'claude-sonnet-4-6', ...cfg })
    ;(a as any).client = fakeClient(sink)
    return { a, sink }
  }
  const a = new AnthropicOAuthAdapter({ model: 'claude-sonnet-4-6', accessToken: 't', ...cfg })
  ;(a as any).getClient = async () => fakeClient(sink)
  return { a, sink }
}

const base = (extra: Partial<StreamMessageOptions> = {}): StreamMessageOptions => ({
  messages: [userMsg('hola')],
  systemPrompt: 'sys',
  ...extra,
})

for (const kind of ['api', 'oauth'] as Kind[]) {
  describe(`${kind} adapter request body`, () => {
    it('thinking OFF (default): no `thinking` key, temperature as given, exact key set', async () => {
      const { a, sink } = build(kind)
      await a.streamMessage(base({ temperature: 0.3, maxTokens: 4096 }))
      const body = sink[0]
      expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'system', 'temperature'])
      expect('thinking' in body).toBe(false)
      expect(body.max_tokens).toBe(4096)
      expect(body.temperature).toBe(0.3)
    })

    it('thinking ON: body carries thinking {enabled,budget}, budget < max_tokens, temperature forced to 1', async () => {
      const { a, sink } = build(kind)
      await a.streamMessage(base({ temperature: 0.2, maxTokens: 16384, thinkingBudgetTokens: 8000 }))
      const body = sink[0]
      expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'system', 'temperature', 'thinking'])
      expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8000 })
      expect(body.max_tokens).toBe(16384)
      expect(body.temperature).toBe(1)
    })

    it('adapter-level default budget applies; per-request 0 turns it back off', async () => {
      const { a, sink } = build(kind, { defaultThinkingBudgetTokens: 4000, defaultMaxTokens: 16384 })
      await a.streamMessage(base())
      await a.streamMessage(base({ thinkingBudgetTokens: 0 }))
      expect(sink[0].thinking).toEqual({ type: 'enabled', budget_tokens: 4000 })
      expect('thinking' in sink[1]).toBe(false)
    })

    it('budget >= max_tokens is clamped below max_tokens before sending', async () => {
      const { a, sink } = build(kind)
      await a.streamMessage(base({ maxTokens: 4096, thinkingBudgetTokens: 10000 }))
      const t = sink[0].thinking as { budget_tokens: number }
      expect(t.budget_tokens).toBe(4096 - 1024)
      expect(t.budget_tokens).toBeLessThan(sink[0].max_tokens as number)
    })

    it('max_tokens too small to fit a legal budget → thinking skipped, temperature untouched', async () => {
      const { a, sink } = build(kind)
      await a.streamMessage(base({ maxTokens: 2000, temperature: 0.5, thinkingBudgetTokens: 8000 }))
      expect('thinking' in sink[0]).toBe(false)
      expect(sink[0].temperature).toBe(0.5)
    })

    it('tool-loop continuation (last message = tool_result) never requests thinking', async () => {
      const { a, sink } = build(kind)
      const toolMsg = {
        info: { role: 'assistant' },
        parts: [
          {
            type: 'tool',
            tool: 't',
            callID: 'c1',
            state: { status: 'completed', input: {}, output: 'x', title: 't', metadata: {}, time: { start: 1, end: 2 } },
          },
        ],
      } as unknown as MessageWithParts
      await a.streamMessage(base({ messages: [userMsg('hola'), toolMsg], temperature: 0.4, thinkingBudgetTokens: 8000 }))
      expect('thinking' in sink[0]).toBe(false)
      expect(sink[0].temperature).toBe(0.4)
    })
  })
}

describe('resolveThinking', () => {
  const msgs = [{ role: 'user', content: 'x' }]
  it('off → passthrough', () => {
    expect(resolveThinking({ maxTokens: 8192, temperature: 0.7, messages: msgs, module: 't' })).toEqual({ temperature: 0.7 })
  })
  it('on → thinking + temperature 1', () => {
    expect(resolveThinking({ requestedBudget: 2048, maxTokens: 8192, temperature: 0.7, messages: msgs, module: 't' })).toEqual({
      thinking: { type: 'enabled', budget_tokens: 2048 },
      temperature: 1,
    })
  })
})
