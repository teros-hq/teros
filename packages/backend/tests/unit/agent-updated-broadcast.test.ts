/**
 * Regression guard — TER-644: changing an agent's avatar must refresh the
 * agents panel WITHOUT a reload.
 *
 * The avatar is uploaded via REST (`POST /api/upload/avatar/:agentId` →
 * `handleAvatarUpload`), a DIFFERENT path from the `agent.update` WS handler. The WS
 * emits `agent.updated` and the client (`useNavbarRealtimeSync`) consumes it to
 * call `updateAgent()`; the REST path emitted NOTHING → the panel kept
 * the old avatar (same pattern as TER-611: mutation without broadcast).
 *
 * The fix shares the payload construction + the broadcast between BOTH paths
 * (`lib/agent-payload.ts`) so they cannot diverge. This test pins the scope
 * (workspace → broadcastToWorkspace, global → broadcastToUser) and the
 * avatarUrl resolution. Deleting the broadcast, changing the scope or returning the raw
 * filename turns it red.
 */

import { describe, expect, it } from 'bun:test'
import { config } from '../../src/config'
import { broadcastAgentUpdated, buildAgentUpdatedPayload } from '../../src/lib/agent-payload'

const BASE = config.static.baseUrl

const baseAgent = {
  agentId: 'agent:iria',
  coreId: 'core:iria',
  name: 'Iria',
  fullName: 'Iria Full',
  role: 'assistant',
  intro: 'hola',
}

describe('buildAgentUpdatedPayload · avatarUrl', () => {
  it('resuelve el filename desnudo del agente con el static base', () => {
    const payload = buildAgentUpdatedPayload({
      ...baseAgent,
      avatarUrl: 'agent_iria-avatar-abcd1234.png',
    })
    expect(payload.avatarUrl).toBe(`${BASE}/agent_iria-avatar-abcd1234.png`)
  })

  it('cae al avatar del core cuando el agente no tiene avatar propio', () => {
    const payload = buildAgentUpdatedPayload({ ...baseAgent }, 'iria.png')
    expect(payload.avatarUrl).toBe(`${BASE}/iria.png`)
  })

  it('incluye los identificadores que el navbar necesita para el upsert', () => {
    const payload = buildAgentUpdatedPayload({ ...baseAgent, workspaceId: 'ws:1' })
    expect(payload.agentId).toBe('agent:iria')
    expect(payload.coreId).toBe('core:iria')
    expect(payload.workspaceId).toBe('ws:1')
  })
})

describe('broadcastAgentUpdated · scope', () => {
  function makeSpy() {
    const calls = { ws: [] as any[], user: [] as any[] }
    const pubSub = {
      broadcastToWorkspace: async (workspaceId: string, event: Record<string, unknown>) => {
        calls.ws.push({ workspaceId, event })
      },
      broadcastToUser: (userId: string, event: Record<string, unknown>) => {
        calls.user.push({ userId, event })
      },
    }
    return { calls, pubSub }
  }

  it('agente con workspace → broadcastToWorkspace(workspaceId, agent.updated)', async () => {
    const { calls, pubSub } = makeSpy()
    await broadcastAgentUpdated(
      pubSub,
      'user:1',
      buildAgentUpdatedPayload({ ...baseAgent, workspaceId: 'ws:42', avatarUrl: 'a-avatar-1.png' }),
    )
    expect(calls.user).toHaveLength(0)
    expect(calls.ws).toHaveLength(1)
    expect(calls.ws[0].workspaceId).toBe('ws:42')
    expect(calls.ws[0].event.type).toBe('agent.updated')
    expect(calls.ws[0].event.agent.agentId).toBe('agent:iria')
    expect(calls.ws[0].event.agent.avatarUrl).toBe(`${BASE}/a-avatar-1.png`)
  })

  it('agente global (sin workspace) → broadcastToUser(userId, agent.updated)', async () => {
    const { calls, pubSub } = makeSpy()
    await broadcastAgentUpdated(
      pubSub,
      'user:7',
      buildAgentUpdatedPayload({ ...baseAgent, avatarUrl: 'a-avatar-2.png' }),
    )
    expect(calls.ws).toHaveLength(0)
    expect(calls.user).toHaveLength(1)
    expect(calls.user[0].userId).toBe('user:7')
    expect(calls.user[0].event.type).toBe('agent.updated')
    expect(calls.user[0].event.agent.avatarUrl).toBe(`${BASE}/a-avatar-2.png`)
  })

  it('agente global sin userId → no emite (no hay a quién entregar)', async () => {
    const { calls, pubSub } = makeSpy()
    await broadcastAgentUpdated(pubSub, undefined, buildAgentUpdatedPayload({ ...baseAgent }))
    expect(calls.ws).toHaveLength(0)
    expect(calls.user).toHaveLength(0)
  })
})
