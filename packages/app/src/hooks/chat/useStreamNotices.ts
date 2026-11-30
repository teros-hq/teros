/**
 * useStreamNotices — shows backend `notice` events (out-of-band, never part of
 * the model prompt) to the user as a toast. Example: an attachment was dropped
 * because the model is not declared in the catalog. Without this the notice
 * would exist only as a WebSocket frame nobody sees.
 */
import { useEffect, useRef } from 'react'
import { useToast } from '../../components/Toast'
import { getTerosClient } from '../../services/terosClientSingleton'

/** Long enough to read a sentence; the default 3 s is too short for this. */
const NOTICE_TOAST_MS = 10_000

export function useStreamNotices(channelId: string | undefined): void {
  const toast = useToast()
  const toastRef = useRef(toast)
  toastRef.current = toast

  useEffect(() => {
    if (!channelId) return
    const client = getTerosClient()
    const handleNotice = (data: any) => {
      if (!data || data.channelId !== channelId) return
      if (typeof data.text !== 'string' || !data.text) return
      toastRef.current.show(data.text, {
        type: data.level === 'error' ? 'error' : 'warning',
        duration: NOTICE_TOAST_MS,
      })
    }
    client.on('notice', handleNotice)
    return () => {
      client.off('notice', handleNotice)
    }
  }, [channelId])
}
