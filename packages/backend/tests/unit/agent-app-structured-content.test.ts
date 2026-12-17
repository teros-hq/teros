/**
 * AAUI-REQ-7 — an Agent App tool's structured result is kept with the call
 * for its inline renderer: on the tool_call_complete chunk and on the tool's
 * message, within a size cap, and never for a non-owner's redacted view.
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */
import { describe, expect, it, mock } from 'bun:test'
import { handleStreamEvent } from '../../src/handlers/message/agent-loop'
import {
  boundedStructuredContent,
  MAX_STRUCTURED_CONTENT_BYTES,
  withoutToolResult,
} from '../../src/handlers/message/streaming-state'

function makeHarness() {
  const broadcastToChannel = mock(() => {})
  const completeToolMessage = mock(async (_data: Record<string, unknown>) => {})
  const ctx: any = {
    broadcastToChannel,
    channelManager: { getChannel: mock(async () => null), getMessage: mock(async () => null) },
    maybeAutonameChannel: mock(async () => {}),
  }
  const streamHelpers: any = {
    getToolCall: () => ({ messageId: 'msg_tool_1', toolCallId: 'tc_1', toolName: 'company-os_get-strategic-view' }),
    completeToolMessage,
  }
  return { ctx, streamHelpers, streamState: { savedMessages: [] } as any, broadcastToChannel, completeToolMessage }
}

async function complete(h: ReturnType<typeof makeHarness>, message: Record<string, unknown>) {
  await handleStreamEvent(
    h.ctx,
    { message: { type: 'tool_complete', toolId: 'tc_1', duration: 3, ...message } } as any,
    'ch_1',
    h.streamState,
    h.streamHelpers,
    null,
  )
  const chunk = h.broadcastToChannel.mock.calls
    .map((c: any[]) => c[1])
    .find((c: any) => c?.chunkType === 'tool_call_complete')
  const stored = h.completeToolMessage.mock.calls[0]?.[0] as Record<string, unknown> | undefined
  return { chunk, stored }
}

describe('AAUI-REQ-7 — structuredContent through the conversation', () => {
  it('[AAUI-AC-6] a completed call carries it on the chunk and to the stored message', async () => {
    const h = makeHarness()
    const structured = { company: { name: 'Flowing' } }
    const { chunk, stored } = await complete(h, { status: 'completed', output: '# Strategy', structuredContent: structured })
    expect(chunk?.structuredContent).toEqual(structured)
    expect(chunk?.toolOutput).toBe('# Strategy')
    expect(stored?.structuredContent).toEqual(structured)
  })

  it('[AAUI-AC-6] a failed call keeps none', async () => {
    const h = makeHarness()
    const { chunk, stored } = await complete(h, { status: 'failed', error: 'boom', structuredContent: { a: 1 } })
    expect(chunk && 'structuredContent' in chunk).toBe(false)
    expect(stored?.structuredContent).toBeUndefined()
  })

  it('[AAUI-AC-6] a result over the cap is not kept', async () => {
    const h = makeHarness()
    const big = { blob: 'x'.repeat(MAX_STRUCTURED_CONTENT_BYTES + 1) }
    const { chunk, stored } = await complete(h, { status: 'completed', output: 'ok', structuredContent: big })
    expect(chunk && 'structuredContent' in chunk).toBe(false)
    expect(stored?.structuredContent).toBeUndefined()
  })

  it('[AAUI-AC-6] only JSON objects and arrays are kept', () => {
    expect(boundedStructuredContent('text')).toBeUndefined()
    expect(boundedStructuredContent(null)).toBeUndefined()
    expect(boundedStructuredContent(42)).toBeUndefined()
    expect(boundedStructuredContent([1, 2])).toEqual([1, 2])
  })

  it('[AAUI-AC-6] a redacted view of the chunk drops it with the rest of the result', () => {
    const redacted = withoutToolResult({ chunkType: 'tool_call_complete', toolOutput: 'o', structuredContent: { a: 1 } })
    expect(redacted).toEqual({ chunkType: 'tool_call_complete' })
  })
})
