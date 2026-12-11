/**
 * Self-wake guard — an agent must NOT be woken by an event that it
 * itself caused (decision Pablo 2026-09-24).
 *
 * Real scenario that kills: a runner does `move-my-task` → board.task_moved →
 * the runner subscribed to its own board wakes itself up → reacts →
 * moves something → event → … self-feedback loop.
 *
 * Contract verified here: when `metadata.actorAgentId === channel.agentId`
 * ONLY the wake is suppressed. The event is always injected and persisted (insert into
 * channel_messages + broadcast to the channel) — the channel sees the event, the agent does not
 * wake itself. With a different actor or no actor, the wake happens normally.
 */

import { describe, expect, it } from 'bun:test';
import { EventHandler } from '../../src/handlers/event-handler';

// ─────────────────────────────────────────────────────────────────────────────
// Harness
// ─────────────────────────────────────────────────────────────────────────────

function makeHandler(channelAgentId = 'agent_runner') {
  const inserted: any[] = [];
  const broadcasts: any[] = [];
  const wakes: Array<{ channelId: string; agentId: string; prompt: string }> = [];

  const db = {
    collection: () => ({
      insertOne: async (doc: any) => {
        inserted.push(doc);
        return { insertedId: 'x' };
      },
    }),
  } as any;

  const channelManager = {
    getChannel: async (channelId: string) =>
      channelId === 'ch_missing' ? null : { channelId, agentId: channelAgentId, workspaceId: 'work_1' },
    saveMessage: async (doc: any) => {
      inserted.push(doc);
    },
  } as any;

  const handler = new EventHandler(db, {} as any, channelManager);
  handler.setPubSubService({
    broadcastToTopic: (_topic: string, msg: any) => {
      broadcasts.push(msg);
    },
  } as any);
  handler.setAgentWakeUpCallback(async (channelId, agentId, prompt) => {
    wakes.push({ channelId, agentId, prompt });
  });

  return { handler, inserted, broadcasts, wakes };
}

const boardEvent = (over: Record<string, unknown> = {}) => ({
  channelId: 'ch_sub',
  message: '📋 Board event: task_moved',
  eventType: 'task_update' as const,
  wakeUpAgent: true,
  metadata: {
    source: 'board_subscription',
    boardEventType: 'board.task_moved',
    boardId: 'board_1',
    taskId: 't1',
    taskTitle: 'Mi tarea',
    ...over,
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Guard active: actor === channel agent
// ─────────────────────────────────────────────────────────────────────────────

describe('self-wake guard', () => {
  it('runner que mueve SU tarea no se auto-despierta, pero el evento SI aparece en su canal', async () => {
    const { handler, inserted, broadcasts, wakes } = makeHandler('agent_runner');

    const res = await handler.handleScheduledEvent(
      boardEvent({ actorAgentId: 'agent_runner' }) as any,
    );

    expect(res).toEqual({ success: true });
    expect(wakes).toEqual([]); // 🔕 guard: sin wake
    expect(inserted).toHaveLength(1); // …pero persistido
    expect(inserted[0].channelId).toBe('ch_sub');
    expect(inserted[0].content.eventData.actorAgentId).toBe('agent_runner');
    // The channel sees the event both ways (message + legacy event)
    expect(broadcasts.map((b) => b.type)).toEqual(['message', 'event']);
  });

  it('actor distinto del agente del canal → wake normal + evento inyectado', async () => {
    const { handler, inserted, wakes } = makeHandler('agent_observer');

    const res = await handler.handleScheduledEvent(
      boardEvent({ actorAgentId: 'agent_runner' }) as any,
    );

    expect(res).toEqual({ success: true });
    expect(wakes).toEqual([
      {
        channelId: 'ch_sub',
        agentId: 'agent_observer',
        prompt: expect.stringContaining('[SYSTEM EVENT - TASK UPDATE]'),
      },
    ]);
    expect(inserted).toHaveLength(1);
  });

  it('sin actor en el metadata → wake normal (p.ej. evento del sistema/autoplay)', async () => {
    const { handler, wakes } = makeHandler('agent_runner');

    const res = await handler.handleScheduledEvent(boardEvent() as any);

    expect(res).toEqual({ success: true });
    expect(wakes).toHaveLength(1);
    expect(wakes[0].agentId).toBe('agent_runner');
  });

  it('actorUserId (manager humano) NO activa el guard → wake normal', async () => {
    const { handler, wakes } = makeHandler('agent_runner');

    await handler.handleScheduledEvent(boardEvent({ actorUserId: 'user_42' }) as any);

    expect(wakes).toHaveLength(1);
  });

  it('wakeUpAgent=false sigue sin despertar y sin log de guard', async () => {
    const { handler, inserted, wakes } = makeHandler('agent_runner');

    await handler.handleScheduledEvent(
      { ...boardEvent({ actorAgentId: 'otro' }), wakeUpAgent: false } as any,
    );

    expect(wakes).toEqual([]);
    expect(inserted).toHaveLength(1);
  });

  it('canal inexistente → no wake, no insercion (sin cambios)', async () => {
    const { handler, inserted, wakes } = makeHandler('agent_runner');

    const res = await handler.handleScheduledEvent(
      { ...boardEvent({ actorAgentId: 'agent_runner' }), channelId: 'ch_missing' } as any,
    );

    expect(res.success).toBe(false);
    expect(wakes).toEqual([]);
    expect(inserted).toEqual([]);
  });
});
