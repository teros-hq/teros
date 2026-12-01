/**
 * A conversation shown in the focused window, while the page is visible, is read
 * (CHAN-REQ-5): it is marked read on the server when it is shown, and again for
 * every reply that arrives while it stays shown. The server then clears its
 * unread count in every session of the person, so no client keeps its own record
 * of what was read and a page reload shows the server's counts.
 */
import { useEffect, useMemo, useState } from "react"
import { findActiveWindowId } from "../../components/navbarV2/primitives"
import { getTerosClient } from "../../services/terosClientSingleton"
import { selectActiveContainerId, useTilingStore } from "../../store/tilingStore"

/** What the hook needs of the client: its events and the read action. */
export interface ReadClient {
  on(event: string, handler: (data: any) => void): void
  off(event: string, handler: (data: any) => void): void
  channel: { markRead(channelId: string): Promise<unknown> }
}

/**
 * The conversation of the focused window, or null when the focused window is not
 * a conversation.
 * @spec CHAN-REQ-5
 */
export function useFocusedChannelId(): string | null {
  const activeContainerId = useTilingStore(selectActiveContainerId)
  const layout = useTilingStore((s) => s.desktops[s.activeDesktopIndex]?.layout ?? null)
  const windows = useTilingStore((s) => s.windows)
  return useMemo(() => {
    const id = findActiveWindowId(layout, activeContainerId)
    const win = id ? windows[id] : null
    return win?.type === "chat" && typeof win.props?.channelId === "string"
      ? win.props.channelId
      : null
  }, [layout, activeContainerId, windows])
}

function isPageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible"
}

/** Whether the page is visible, kept live. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(isPageVisible)
  useEffect(() => {
    if (typeof document === "undefined") return
    const update = () => setVisible(isPageVisible())
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [])
  return visible
}

/**
 * Marks `channelId` read while it is shown and the page is visible: once when it
 * becomes so, and for each unread reply announced while it stays so.
 * @spec CHAN-REQ-5
 */
export function useMarkConversationReadWhileShown(
  channelId: string | null,
  visible: boolean,
  client: ReadClient,
): void {
  useEffect(() => {
    if (!channelId || !visible) return
    const markRead = () => {
      client.channel.markRead(channelId).catch((err) => {
        console.error("[useMarkConversationReadWhileShown] Error marking channel as read:", err)
      })
    }
    markRead()
    // The shown conversation's window is subscribed to it, so its replies come as
    // channel_status, for the owner and for every member alike.
    const onChannelStatus = (data: any) => {
      if (data?.channelId === channelId && data.hasUnread === true) markRead()
    }
    // Each saved reply announces the owner's count while the turn runs (CHAN-REQ-5).
    const onListStatus = (data: any) => {
      if (data?.channel?.channelId === channelId && data.channel.unreadCount > 0) markRead()
    }
    client.on("channel_status", onChannelStatus)
    client.on("channel_list_status", onListStatus)
    return () => {
      client.off("channel_status", onChannelStatus)
      client.off("channel_list_status", onListStatus)
    }
  }, [channelId, visible, client])
}

/**
 * The conversation of the focused window is read while the page is visible.
 * Mounted once, next to the navbar.
 * @spec CHAN-REQ-5
 */
export function useMarkShownConversationRead(): void {
  const channelId = useFocusedChannelId()
  const visible = usePageVisible()
  const client = useMemo(() => getTerosClient() as unknown as ReadClient, [])
  useMarkConversationReadWhileShown(channelId, visible, client)
}
