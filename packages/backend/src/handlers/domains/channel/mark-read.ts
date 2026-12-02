/**
 * channel.mark-read — Mark a channel as read for the current user, and clear its
 * unread count in every session of that user.
 */

import type { WsHandlerContext } from "@teros/shared"
import { channelListScope } from "@teros/shared"
import type { ChannelManager } from "../../../services/channel-manager"
import type { SessionManager } from "../../../services/session-manager"

interface MarkChannelReadData {
  channelId: string
}

/** @spec CHAN-REQ-5 */
export function createMarkReadHandler(
  channelManager: ChannelManager,
  sessionManager: SessionManager,
) {
  return async function markChannelRead(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as MarkChannelReadData

    await channelManager.markChannelAsRead(data.channelId, ctx.userId)

    const channel = await channelManager.getChannel(data.channelId)
    if (channel) {
      const message = JSON.stringify({
        type: "channel_list_status",
        channelId: data.channelId,
        action: "updated",
        channel: { channelId: data.channelId, hasUnread: false, ...channelListScope(channel) },
      })
      for (const session of sessionManager.getUserSessions(ctx.userId)) {
        if (session.ws.readyState === session.ws.OPEN) session.ws.send(message)
      }
    }

    return { channelId: data.channelId }
  }
}
