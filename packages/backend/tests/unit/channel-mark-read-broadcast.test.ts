/**
 * channel.mark-read clears the unread count in every session of the person who
 * read, and in no one else's (CHAN-REQ-5).
 */
import { describe, expect, it } from "bun:test"
import { createMarkReadHandler } from "../../src/handlers/domains/channel/mark-read"

function session(open = true) {
  const sent: string[] = []
  return { sent, ws: { OPEN: 1, readyState: open ? 1 : 3, send: (m: string) => sent.push(m) } }
}

describe("channel.mark-read", () => {
  it("[CHAN-AC-12] sends hasUnread false with the list scope to every open session of the reader only", async () => {
    const reader = [session(), session(), session(false)]
    const other = [session()]
    const marked: Array<[string, string]> = []
    const channelManager = {
      markChannelAsRead: async (channelId: string, userId: string) => {
        marked.push([channelId, userId])
      },
      getChannel: async () => ({ channelId: "ch_1", workspaceId: "ws_1", userId: "u_owner" }),
    }
    const sessionManager = {
      getUserSessions: (userId: string) =>
        userId === "u_reader" ? reader : userId === "u_owner" ? other : [],
    }
    const handler = createMarkReadHandler(channelManager as never, sessionManager as never)

    expect(await handler({ userId: "u_reader" } as never, { channelId: "ch_1" })).toEqual({
      channelId: "ch_1",
    })

    expect(marked).toEqual([["ch_1", "u_reader"]])
    for (const s of reader.slice(0, 2)) {
      expect(s.sent.map((m) => JSON.parse(m))).toEqual([
        {
          type: "channel_list_status",
          channelId: "ch_1",
          action: "updated",
          channel: {
            channelId: "ch_1",
            hasUnread: false,
            workspaceId: "ws_1",
            headless: false,
            originChannelId: null,
          },
        },
      ])
    }
    expect(reader[2].sent).toEqual([])
    expect(other[0].sent).toEqual([])
  })
})
