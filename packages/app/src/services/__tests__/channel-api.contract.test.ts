/**
 * ChannelApi — contract / boundary tests.
 *
 * The domain APIs are thin typed wrappers over Transport.request(action, payload,
 * options). The contract that matters is the EXACT action, payload and options
 * each method emits (a wrong field name or a dropped conditional silently breaks
 * the wire), plus ChannelApi.getMessages — which, uniquely, resolves off a
 * `messages_history` *event* filtered by channelId. That event path has a real
 * race (two getMessages for the same channel both settle on the first response)
 * and is exactly where a foreign-channel response could resolve the wrong promise.
 *
 * Runner: bun:test (pure logic, node-env).
 */
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'
import { ChannelApi, type IEventEmitter } from '../ChannelApi'
import { CapturingTransport, flush, track } from './_helpers'

/** An emitter that actually registers/removes/fires handlers, so leaks show up. */
class FakeEmitter implements IEventEmitter {
  handlers = new Map<string, Set<Function>>()
  on(event: string, listener: Function): void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set())
    this.handlers.get(event)!.add(listener)
  }
  off(event: string, listener: Function): void {
    this.handlers.get(event)?.delete(listener)
  }
  emit(event: string, data: unknown): void {
    this.handlers.get(event)?.forEach((h) => h(data))
  }
  count(event: string): number {
    return this.handlers.get(event)?.size ?? 0
  }
}

// ============================================================================
// Request payload contract — the exact frame each method emits
// ============================================================================

describe('ChannelApi — request payload contract', () => {
  let transport: CapturingTransport
  let api: ChannelApi

  beforeEach(() => {
    transport = new CapturingTransport()
    api = new ChannelApi(transport)
  })

  it('list(null) sends workspaceId:null — null means "all", undefined means "omit" (boundary)', () => {
    void api.list(null)
    // The guard is `workspaceId !== undefined`, so null is a meaningful value, not skipped.
    expect(transport.last().payload).toEqual({ workspaceId: null })
  })

  it('moveToWorkspace sends { channelId, targetWorkspaceId } — NOT workspaceId (backend expects targetWorkspaceId)', () => {
    void api.moveToWorkspace('ch_1', 'ws_target')
    expect(transport.last()).toEqual({
      action: 'channel.move-to-workspace',
      payload: { channelId: 'ch_1', targetWorkspaceId: 'ws_target' },
      options: undefined,
    })
  })
})

// ============================================================================
// getMessages — event-driven resolution, the channelId race, and lifecycle
// ============================================================================

describe('ChannelApi.getMessages', () => {
  let transport: CapturingTransport
  let emitter: FakeEmitter
  let api: ChannelApi

  beforeEach(() => {
    jest.useFakeTimers()
    transport = new CapturingTransport()
    emitter = new FakeEmitter()
    api = new ChannelApi(transport, emitter)
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends the request and resolves from the matching messages_history event', async () => {
    const p = api.getMessages('ch_1', 25, 'before_x')
    // contract of the underlying request frame
    expect(transport.last()).toEqual({
      action: 'channel.get-messages',
      payload: { channelId: 'ch_1', limit: 25, before: 'before_x' },
      options: undefined,
    })
    expect(emitter.count('messages_history')).toBe(1) // listener registered

    // Token usage is admin-only (2026-10-30): messages_history no longer
    // carries tokenBudget — admins read it via admin-api.channel-token-budget.
    emitter.emit('messages_history', {
      channelId: 'ch_1',
      messages: [{ messageId: 'm1' }],
      hasMore: true,
    })
    await expect(p).resolves.toEqual({
      messages: [{ messageId: 'm1' }],
      hasMore: true,
      tokenBudget: undefined,
    })
    expect(emitter.count('messages_history')).toBe(0) // listener cleaned up
  })

  it('omits `before` from the payload when not provided', () => {
    void api.getMessages('ch_1')
    expect(transport.last().payload).toEqual({ channelId: 'ch_1', limit: 50 })
  })

  it('defaults messages to [] and hasMore to false when absent (existence boundary)', async () => {
    const p = api.getMessages('ch_1')
    emitter.emit('messages_history', { channelId: 'ch_1' })
    await expect(p).resolves.toEqual({ messages: [], hasMore: false, tokenBudget: undefined })
  })

  it('a response for a different channel does NOT resolve this promise (race guard)', async () => {
    const pA = api.getMessages('ch_A')
    const pB = api.getMessages('ch_B')
    const sA = track(pA)

    emitter.emit('messages_history', { channelId: 'ch_B', messages: [{ messageId: 'b1' }], hasMore: false })
    await flush()

    expect(sA.v).toBe('pending') // ch_A still waiting — the guard kept channels apart
    await expect(pB).resolves.toEqual({ messages: [{ messageId: 'b1' }], hasMore: false, tokenBudget: undefined })
    expect(emitter.count('messages_history')).toBe(1) // only ch_A's listener remains
  })

  it('serializes calls for the same channel so each gets its own response (BUG-2)', async () => {
    const page1 = api.getMessages('ch_1', 50) // runs immediately
    const page2 = api.getMessages('ch_1', 50, 'before_x') // waits for page1 to settle
    const s2 = track(page2)

    emitter.emit('messages_history', { channelId: 'ch_1', messages: [{ id: 'newest' }], hasMore: true })
    await expect(page1).resolves.toMatchObject({ messages: [{ id: 'newest' }] })
    expect(s2.v).toBe('pending') // page2 must NOT be satisfied by page1's response

    await flush() // page2 runs now that page1 settled
    emitter.emit('messages_history', { channelId: 'ch_1', messages: [{ id: 'older' }], hasMore: false })
    await expect(page2).resolves.toMatchObject({ messages: [{ id: 'older' }] })
  })

  it('rejects and unsubscribes on timeout', async () => {
    const p = api.getMessages('ch_1')
    const s = track(p)
    p.catch(() => {})

    jest.advanceTimersByTime(9999)
    await flush()
    expect(s.v).toBe('pending')

    jest.advanceTimersByTime(1)
    await flush()
    expect(s.v).toBe('rejected')
    expect(emitter.count('messages_history')).toBe(0) // listener removed on timeout
  })

  it('rejects and unsubscribes when the underlying request fails', async () => {
    transport.rejectWith = new Error('NOT_CONNECTED')
    const p = api.getMessages('ch_1')
    await expect(p).rejects.toThrow('NOT_CONNECTED')
    expect(emitter.count('messages_history')).toBe(0)
  })

  it('a failed call does not block the next call for the same channel (serialization is fault-tolerant)', async () => {
    transport.rejectWith = new Error('boom') // first call rejects
    const p1 = api.getMessages('ch_1')
    await expect(p1).rejects.toThrow('boom')

    transport.rejectWith = null
    const p2 = api.getMessages('ch_1', 50, 'before_x') // must still run after the failure
    await flush()
    emitter.emit('messages_history', { channelId: 'ch_1', messages: [{ id: 'ok' }], hasMore: false })
    await expect(p2).resolves.toMatchObject({ messages: [{ id: 'ok' }] })
  })
})
