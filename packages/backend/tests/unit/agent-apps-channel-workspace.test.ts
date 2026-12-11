/**
 * getAgentApps uses the channel workspace (AGWS-REQ-1).
 * A workspace agent is not resolved in another workspace. A superagent is.
 */

import { describe, expect, it } from 'bun:test'
import { McaService } from '../../src/services/mca-service'

const WORK_A = 'work_a'
const WORK_B = 'work_b'
const AGENT = 'agent_ria'
const SUPER = 'agent_super'

function match(doc: Record<string, unknown>, filter: Record<string, unknown> | undefined): boolean {
  return Object.entries(filter ?? {}).every(([key, value]) => {
    if (value && typeof value === 'object' && '$in' in (value as object)) {
      return (value as { $in: unknown[] }).$in.includes(doc[key])
    }
    return doc[key] === value
  })
}

function makeDb(stores: Record<string, Record<string, unknown>[]>) {
  return {
    collection(name: string) {
      const rows = (stores[name] ??= [])
      return {
        findOne: async (filter: Record<string, unknown>) => rows.find((row) => match(row, filter)) ?? null,
        find: (filter: Record<string, unknown>) => ({
          toArray: async () => rows.filter((row) => match(row, filter)),
        }),
      }
    },
  } as any
}

function app(appId: string, workspaceId: string) {
  return {
    appId,
    mcaId: 'mca.teros.datetime',
    ownerId: workspaceId,
    ownerType: 'workspace',
    name: appId,
    scope: 'shared',
    status: 'active',
  }
}

function stores() {
  return {
    agents: [
      { agentId: AGENT, workspaceId: WORK_A, ownerId: 'user_a' },
      { agentId: SUPER, workspaceId: null, ownerId: 'user_super' },
    ],
    workspaces: [
      { workspaceId: WORK_A, ownerId: 'user_a' },
      { workspaceId: WORK_B, ownerId: 'user_b' },
    ],
    apps: [app('app_a', WORK_A), app('app_b', WORK_B)],
    agent_app_access: [
      { agentId: AGENT, appId: 'app_a' },
      { agentId: AGENT, appId: 'app_b' },
      { agentId: SUPER, appId: 'app_a' },
      { agentId: SUPER, appId: 'app_b' },
    ],
    mca_catalog: [{ mcaId: 'mca.teros.datetime', status: 'active', availability: { enabled: true } }],
  }
}

function service() {
  return new McaService(makeDb(stores()))
}

describe('getAgentApps channel workspace', () => {
  it('[AGWS-AC-1] a non-superagent from workspace A is refused in a channel of workspace B', async () => {
    await expect(service().getAgentApps(AGENT, WORK_B)).rejects.toThrow(
      /belongs to workspace work_a, not channel workspace work_b/,
    )
  })

  it('[AGWS-AC-1] the same agent in its own workspace receives that workspace\'s apps', async () => {
    const result = await service().getAgentApps(AGENT, WORK_A)
    expect(result.apps.map((entry) => entry.app.appId)).toEqual(['app_a'])
  })

  it('[AGWS-AC-1] a superagent in a channel of workspace B receives B\'s apps', async () => {
    const result = await service().getAgentApps(SUPER, WORK_B)
    expect(result.apps.map((entry) => entry.app.appId)).toEqual(['app_b'])
  })

  it('[AGWS-AC-1] a missing workspace throws and does not use the agent workspace', async () => {
    await expect(service().getAgentApps(AGENT)).rejects.toThrow(/workspaceId is required/)
    await expect(service().getAgentApps(AGENT, '   ')).rejects.toThrow(/workspaceId is required/)
  })
})
