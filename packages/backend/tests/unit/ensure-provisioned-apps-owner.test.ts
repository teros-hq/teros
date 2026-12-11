import { describe, expect, it } from 'bun:test'
import type { Db } from 'mongodb'
import { McaService } from '../../src/services/mca-service'

function serviceWithAgent(agent: Record<string, unknown> | null): McaService {
  const db = {
    collection: () => ({
      findOne: async () => agent,
    }),
  }
  return new McaService(db as unknown as Db)
}

describe('ensureProvisionedApps owner', () => {
  it('[SYSOWN-AC-3] an agent with no ownerId throws and does not provision', async () => {
    const cases: Array<Record<string, unknown> | null> = [
      null,
      { agentId: 'agent_1' },
      { agentId: 'agent_1', ownerId: null },
      { agentId: 'agent_1', ownerId: '' },
      { agentId: 'agent_1', ownerId: '   ' },
    ]
    for (const agent of cases) {
      const service = serviceWithAgent(agent)
      await expect(service.ensureProvisionedApps('agent_1', 'work_1')).rejects.toThrow(
        'agent agent_1 has no ownerId',
      )
    }
  })
})
