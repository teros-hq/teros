/**
 * A channel message is not stored when the channel has no workspace (CHAN-REQ-14).
 */

import { describe, expect, it } from 'bun:test'
import { ChannelManager } from '../../src/services/channel-manager'
import { EventHandler } from '../../src/handlers/event-handler'

function dbFor(channels: Array<{ channelId: string; workspaceId?: string; agentId?: string }>) {
  const inserted: unknown[] = []
  const db = {
    collection(name: string) {
      if (name === 'channels') {
        return {
          findOne: async (filter: { channelId?: string }) =>
            channels.find((channel) => channel.channelId === filter.channelId) ?? null,
          updateOne: async () => ({ modifiedCount: 1 }),
        }
      }
      if (name === 'channel_messages') {
        return {
          insertOne: async (doc: unknown) => {
            inserted.push(doc)
            return { acknowledged: true }
          },
        }
      }
      return {
        findOne: async () => null,
        find: () => ({ toArray: async () => [] }),
        updateOne: async () => ({ modifiedCount: 0 }),
        insertOne: async () => ({ acknowledged: true }),
      }
    },
  }
  return { db: db as any, inserted }
}

const message = (channelId: string, workspaceId?: string) =>
  ({
    messageId: 'msg_1',
    channelId,
    role: 'user',
    content: { type: 'text', text: 'hi' },
    timestamp: '2026-12-07T00:00:00.000Z',
    ...(workspaceId ? { workspaceId } : {}),
  }) as any

describe('ChannelManager.saveMessage workspace', () => {
  it('[CHAN-AC-14] a channel with no workspaceId throws and nothing is inserted', async () => {
    const { db, inserted } = dbFor([{ channelId: 'ch_legacy' }])
    const manager = new ChannelManager(db, {} as any)

    await expect(manager.saveMessage(message('ch_legacy', 'work_on_the_message'))).rejects.toThrow(
      /Channel ch_legacy has no workspaceId/,
    )
    expect(inserted).toEqual([])
  })

  it('[CHAN-AC-14] a blank workspaceId throws and nothing is inserted', async () => {
    const { db, inserted } = dbFor([{ channelId: 'ch_blank', workspaceId: '   ' }])
    const manager = new ChannelManager(db, {} as any)

    await expect(manager.saveMessage(message('ch_blank'))).rejects.toThrow(/workspaceId/)
    expect(inserted).toEqual([])
  })

  it('[CHAN-AC-14] the stored workspaceId is the channel\'s, not the message\'s', async () => {
    const { db, inserted } = dbFor([{ channelId: 'ch_ok', workspaceId: 'work_channel' }])
    const manager = new ChannelManager(db, {} as any)

    await manager.saveMessage(message('ch_ok', 'work_other'))
    expect(inserted).toHaveLength(1)
    expect((inserted[0] as { workspaceId: string }).workspaceId).toBe('work_channel')
  })
})

describe('EventHandler message insert', () => {
  it('[CHAN-AC-14] an event for a channel with no workspace is not inserted', async () => {
    const { db, inserted } = dbFor([{ channelId: 'ch_legacy', agentId: 'agent_1' }])
    const manager = new ChannelManager(db, {} as any)
    const handler = new EventHandler(db, {} as any, manager)

    const result = await handler.handleScheduledEvent({
      channelId: 'ch_legacy',
      message: 'ping',
      eventType: 'reminder',
    })

    expect(result.success).toBe(false)
    expect(result.error).toMatch(/workspaceId/)
    expect(inserted).toEqual([])
  })

  it('[CHAN-AC-14] an event stores the channel workspaceId', async () => {
    const { db, inserted } = dbFor([{ channelId: 'ch_ok', workspaceId: 'work_1', agentId: 'agent_1' }])
    const manager = new ChannelManager(db, {} as any)
    const handler = new EventHandler(db, {} as any, manager)

    const result = await handler.handleScheduledEvent({
      channelId: 'ch_ok',
      message: 'ping',
      eventType: 'reminder',
    })

    expect(result.success).toBe(true)
    expect(inserted).toHaveLength(1)
    expect((inserted[0] as { workspaceId: string }).workspaceId).toBe('work_1')
  })
})
