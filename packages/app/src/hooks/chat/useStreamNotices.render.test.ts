/**
 * useStreamNotices — a backend `notice` for THIS channel is shown as a toast
 * (error level → error toast, otherwise warning); other channels and malformed
 * payloads are ignored; the listener is removed on unmount.
 */
import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => {
  const listeners = new Map<string, Set<(d: unknown) => void>>()
  return {
    listeners,
    client: {
      on: (e: string, h: (d: unknown) => void) => {
        if (!listeners.has(e)) listeners.set(e, new Set())
        listeners.get(e)!.add(h)
      },
      off: (e: string, h: (d: unknown) => void) => listeners.get(e)?.delete(h),
    },
    show: vi.fn(),
  }
})
vi.mock('../../services/terosClientSingleton', () => ({ getTerosClient: () => hoisted.client }))
vi.mock('../../components/Toast', () => ({ useToast: () => ({ show: hoisted.show }) }))

import { useStreamNotices } from './useStreamNotices'

const emit = (d: unknown) => act(() => { for (const h of hoisted.listeners.get('notice') ?? []) h(d) })

describe('useStreamNotices', () => {
  it('toasts a notice for this channel and cleans up', () => {
    const { unmount } = renderHook(() => useStreamNotices('c1'))
    emit({ channelId: 'c1', level: 'error', code: 'x', text: 'Este modelo (m) no está declarado…' })
    expect(hoisted.show).toHaveBeenCalledWith('Este modelo (m) no está declarado…', { type: 'error', duration: 10000 })
    emit({ channelId: 'c1', level: 'warning', text: 'w' })
    expect(hoisted.show).toHaveBeenLastCalledWith('w', { type: 'warning', duration: 10000 })
    hoisted.show.mockClear()
    emit({ channelId: 'other', text: 'nope' })
    emit({ channelId: 'c1' })
    expect(hoisted.show).not.toHaveBeenCalled()
    unmount()
    expect(hoisted.listeners.get('notice')?.size).toBe(0)
  })
})
