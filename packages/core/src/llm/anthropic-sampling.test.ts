import { describe, expect, it } from 'bun:test'
import { AnthropicLLMAdapter } from './AnthropicLLMAdapter'
import { AnthropicOAuthAdapter } from './AnthropicOAuthAdapter'
import { anthropicAcceptsTemperature } from './anthropic-sampling'
import type { MessageWithParts } from '../session/types'

describe('anthropicAcceptsTemperature', () => {
  it('[ASAMP-AC-1] the current generation and unknown models do not accept temperature', () => {
    for (const model of [
      'claude-opus-4-7',
      'claude-opus-4-8',
      'claude-opus-5',
      'claude-opus-5-5',
      'claude-sonnet-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5',
      'claude-fable-5-2',
      'claude-something-6',
    ]) {
      expect({ model, accepts: anthropicAcceptsTemperature(model) }).toEqual({ model, accepts: false })
    }
  })

  it('[ASAMP-AC-2] the older models accept temperature, with or without a date suffix', () => {
    for (const model of [
      'claude-sonnet-4-6',
      'claude-sonnet-4-5-20250929',
      'claude-opus-4-6',
      'claude-opus-4-1-20250805',
      'claude-haiku-4-5',
      'claude-3-5-sonnet-20241022',
    ]) {
      expect({ model, accepts: anthropicAcceptsTemperature(model) }).toEqual({ model, accepts: true })
    }
  })
})

const userMsg = { info: { role: 'user' }, parts: [{ type: 'text', text: 'hola' }] } as unknown as MessageWithParts

function fakeClient(sink: Array<Record<string, unknown>>) {
  return {
    messages: {
      stream: async (body: Record<string, unknown>) => {
        sink.push(JSON.parse(JSON.stringify(body)))
        return {
          controller: { abort() {} },
          async *[Symbol.asyncIterator]() {},
          finalMessage: async () => ({
            content: [{ type: 'text', text: 'ok' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
            model: 'm',
          }),
        }
      },
    },
  }
}

async function bodyFor(kind: 'api' | 'oauth', model: string): Promise<Record<string, unknown>> {
  const sink: Array<Record<string, unknown>> = []
  if (kind === 'api') {
    const a = new AnthropicLLMAdapter({ apiKey: 'k', model })
    ;(a as any).client = fakeClient(sink)
    await a.streamMessage({ messages: [userMsg], systemPrompt: 'sys', temperature: 0.3 })
  } else {
    const a = new AnthropicOAuthAdapter({ model, accessToken: 't' })
    ;(a as any).getClient = async () => fakeClient(sink)
    await a.streamMessage({ messages: [userMsg], systemPrompt: 'sys', temperature: 0.3 })
  }
  return sink[0]
}

for (const kind of ['api', 'oauth'] as const) {
  describe(`${kind} adapter temperature`, () => {
    it('[ASAMP-AC-3] no temperature key for claude-opus-5, the caller value for claude-sonnet-4-6', async () => {
      expect('temperature' in (await bodyFor(kind, 'claude-opus-5'))).toBe(false)
      expect((await bodyFor(kind, 'claude-sonnet-4-6')).temperature).toBe(0.3)
    })
  })
}
