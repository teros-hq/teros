/**
 * channel.list says which conversations wait for the person, so a page load shows
 * them before any is opened (ATTN-REQ-5).
 */
import { describe, expect, it } from "bun:test"
import { createListChannelsHandler } from "../../src/handlers/domains/channel/list"

describe("channel.list — waiting state", () => {
  it("[ATTN-AC-6] marks the conversations that wait and only those", async () => {
    const channelManager = {
      listUserChannels: async () => ({
        channels: [{ channelId: "ch_wait" }, { channelId: "ch_decide" }, { channelId: "ch_idle" }],
        nextCursor: null,
        hasMore: false,
      }),
    }
    const handler = createListChannelsHandler(channelManager as never, async () => new Set(["ch_wait"]), async () => new Set(["ch_decide"]))

    const result = (await handler({ userId: "u1" } as never, { workspaceId: "w1" })) as {
      channels: Array<{ channelId: string; externalActionRequested: boolean }>
    }

    expect(result.channels).toEqual([
      { channelId: "ch_wait", externalActionRequested: true },
      { channelId: "ch_decide", externalActionRequested: true },
      { channelId: "ch_idle", externalActionRequested: false },
    ])
  })
})
