/**
 * Skills are read in one workspace (SKWS).
 *
 * The access query always carries the workspace. Callers take that workspace
 * from the channel or the execution, and a missing one is an error. The
 * migration assigns a workspace only when a single value can be derived.
 */

import { describe, expect, it, mock } from 'bun:test'
import { SkillService, SKILL_WORKSPACE_REQUIRED } from '../../src/services/skill-service'
import { createGetAgentSkillsHandler } from '../../src/handlers/domains/skill/get-agent-skills'
import { handleSkillGetAgentSkills } from '../../src/routes/mca-resources-handlers'
import { ModelService } from '../../src/services/model-service'
import migration, { planSkillWorkspaceAssignments } from '../../src/migrations/20261207_003_skill_workspace_id'
import type { ServerResponse } from 'http'

const AGENT = 'agent_same'
const WORK_A = 'work_a'
const WORK_B = 'work_b'

function skillDoc(skillId: string, workspaceId: string, name: string) {
  return {
    skillId,
    workspaceId,
    name,
    content: `content-${name}`,
    tags: [],
    createdBy: 'user',
    createdAt: 'now',
    updatedAt: 'now',
  }
}

function accessRow(skillId: string, workspaceId: string, order: number) {
  return { agentId: AGENT, skillId, workspaceId, enabled: true, order }
}

describe('SkillService.getAgentSkills workspace scope', () => {
  it('[SKWS-AC-1] workspace A does not see workspace B skills for the same agent', async () => {
    const access = [accessRow('sk_a', WORK_A, 0), accessRow('sk_b', WORK_B, 1)]
    const skills = [skillDoc('sk_a', WORK_A, 'Alpha'), skillDoc('sk_b', WORK_B, 'Beta')]
    let query: Record<string, unknown> | undefined
    const db = {
      collection(name: string) {
        if (name === 'agent_skill_access') {
          return {
            find(filter: Record<string, unknown>) {
              query = filter
              const rows = access.filter(
                (row) =>
                  row.agentId === filter.agentId &&
                  row.enabled === filter.enabled &&
                  row.workspaceId === filter.workspaceId,
              )
              return { sort: () => ({ toArray: async () => rows }) }
            },
          }
        }
        return {
          find(filter: { skillId?: { $in?: string[] } }) {
            const ids = filter.skillId?.$in ?? []
            return { toArray: async () => skills.filter((skill) => ids.includes(skill.skillId)) }
          },
        }
      },
    }
    const svc = new SkillService(db as any)

    const result = await svc.getAgentSkills(AGENT, WORK_A)

    expect(query).toEqual({ agentId: AGENT, enabled: true, workspaceId: WORK_A })
    expect(result.map((skill) => skill.skillId)).toEqual(['sk_a'])
    expect(result.some((skill) => skill.workspaceId === WORK_B)).toBe(false)
  })

  it('[SKWS-AC-1] a skill document from workspace B is dropped even when the access row names A', async () => {
    const access = [accessRow('sk_foreign', WORK_A, 0)]
    const skills = [skillDoc('sk_foreign', WORK_B, 'Foreign')]
    const db = {
      collection(name: string) {
        if (name === 'agent_skill_access') {
          return {
            find() {
              return { sort: () => ({ toArray: async () => access }) }
            },
          }
        }
        return {
          find() {
            return { toArray: async () => skills }
          },
        }
      },
    }
    const svc = new SkillService(db as any)

    expect(await svc.getAgentSkills(AGENT, WORK_A)).toEqual([])
  })

  it('[SKWS-AC-1] a blank workspace throws and does not query access', async () => {
    const find = mock(() => ({ sort: () => ({ toArray: async () => [] }) }))
    const db = {
      collection() {
        return { find }
      },
    }
    const svc = new SkillService(db as any)

    await expect(svc.getAgentSkills(AGENT, '   ')).rejects.toThrow(/workspaceId/)
    await expect(svc.getAgentSkills(AGENT, undefined as unknown as string)).rejects.toThrow(SKILL_WORKSPACE_REQUIRED)
    expect(find).not.toHaveBeenCalled()
  })
})

describe('skill prompt workspace', () => {
  function promptService(channelWorkspace?: string) {
    const getPartitionedAgentSkills = mock(async () => ({ alwaysOn: [], onDemandIndex: [] }))
    const db = {
      collection(name: string) {
        if (name === 'channels' && channelWorkspace) {
          return { findOne: async () => ({ workspaceId: channelWorkspace }) }
        }
        return {
          findOne: async () => null,
          find: () => ({ toArray: async () => [] }),
        }
      },
    }
    const service = new ModelService(db as any)
    ;(service as any).skillService = { getPartitionedAgentSkills }
    const core = { systemPrompt: 'CORE' }
    const agent = {
      agentId: AGENT,
      name: 'Iria',
      fullName: 'Iria Devon',
      role: 'assistant',
      workspaceId: 'work_agent',
    }
    return { service, core, agent, getPartitionedAgentSkills }
  }

  it('[SKWS-AC-2] the prompt uses the execution workspace, not the agent workspace', async () => {
    const { service, core, agent, getPartitionedAgentSkills } = promptService('work_channel')
    await (service as any).buildSystemPrompt(
      core, agent, undefined, undefined, undefined, undefined, 'ch_1', { workspaceId: 'work_exec' },
    )
    expect(getPartitionedAgentSkills).toHaveBeenCalledWith(AGENT, 'work_exec')
  })

  it('[SKWS-AC-2] with no execution workspace the prompt uses the channel', async () => {
    const { service, core, agent, getPartitionedAgentSkills } = promptService('work_channel')
    await (service as any).buildSystemPrompt(
      core, agent, undefined, undefined, undefined, undefined, 'ch_1', undefined,
    )
    expect(getPartitionedAgentSkills).toHaveBeenCalledWith(AGENT, 'work_channel')
  })

  it('[SKWS-AC-2] a prompt with no channel and no execution workspace throws', async () => {
    const { service, core, agent, getPartitionedAgentSkills } = promptService()
    await expect(
      (service as any).buildSystemPrompt(
        core, agent, undefined, undefined, undefined, undefined, undefined, undefined,
      ),
    ).rejects.toThrow(/workspaceId/)
    expect(getPartitionedAgentSkills).not.toHaveBeenCalled()
  })
})

describe('HTTP skill.get-agent-skills', () => {
  function dbFor(opts: { channelWorkspace?: string; callerWorkspace?: string }) {
    const channels = [
      ...(opts.channelWorkspace ? [{ channelId: 'ch_main', workspaceId: opts.channelWorkspace }] : [{ channelId: 'ch_main' }]),
      ...(opts.callerWorkspace ? [{ channelId: 'ch_caller', workspaceId: opts.callerWorkspace }] : []),
    ]
    return {
      collection(name: string) {
        const rows =
          name === 'channels'
            ? channels
            : name === 'agents'
              ? [{ agentId: AGENT, workspaceId: 'work_agent', ownerId: 'user_1' }]
              : name === 'workspaces'
                ? [
                    { workspaceId: 'work_agent', ownerId: 'user_1', status: 'active' },
                    { workspaceId: WORK_A, ownerId: 'user_1', status: 'active' },
                    { workspaceId: WORK_B, ownerId: 'user_1', status: 'active' },
                  ]
                : []
        return {
          findOne: async (filter: Record<string, unknown>) =>
            rows.find((row) => Object.entries(filter).every(([key, value]) => (row as any)[key] === value)) ?? null,
        }
      },
    }
  }

  function response() {
    let status = 0
    let body: any
    const res = {
      writeHead(code: number) {
        status = code
      },
      end(payload: string) {
        body = JSON.parse(payload)
      },
    } as unknown as ServerResponse
    return { res, read: () => ({ status, body }) }
  }

  it('[SKWS-AC-2] the HTTP route reads the channel workspace, not the agent workspace', async () => {
    const getAgentSkills = mock(async () => [])
    const { res, read } = response()
    await handleSkillGetAgentSkills(
      res,
      { userId: 'user_1', channelId: 'ch_main' },
      dbFor({ channelWorkspace: WORK_A }) as any,
      AGENT,
      { getAgentSkills } as any,
    )
    expect(read().status).toBe(200)
    expect(getAgentSkills).toHaveBeenCalledWith(AGENT, WORK_A)
  })

  it('[SKWS-AC-2] grant mode uses callerChannelId', async () => {
    const getAgentSkills = mock(async () => [])
    const { res } = response()
    await handleSkillGetAgentSkills(
      res,
      { userId: 'user_1', channelId: 'app_grant', callerChannelId: 'ch_caller' },
      dbFor({ callerWorkspace: WORK_B }) as any,
      AGENT,
      { getAgentSkills } as any,
    )
    expect(getAgentSkills).toHaveBeenCalledWith(AGENT, WORK_B)
  })

  it('[SKWS-AC-2] a channel with no workspace is 400 and does not read skills', async () => {
    const getAgentSkills = mock(async () => [])
    const { res, read } = response()
    await handleSkillGetAgentSkills(
      res,
      { userId: 'user_1', channelId: 'ch_main' },
      dbFor({}) as any,
      AGENT,
      { getAgentSkills } as any,
    )
    expect(read().status).toBe(400)
    expect(read().body.error).toContain('workspaceId')
    expect(getAgentSkills).not.toHaveBeenCalled()
  })
})

describe('skill workspace migration', () => {
  it('[SKWS-AC-3] the agent single workspace fills a blank skill and its grant', () => {
    const plan = planSkillWorkspaceAssignments(
      [{ skillId: 'sk_1' }],
      [{ agentId: AGENT, skillId: 'sk_1' }],
      [{ agentId: AGENT, workspaceId: WORK_A }],
    )
    expect(plan.accessUpdates).toEqual([{ agentId: AGENT, skillId: 'sk_1', workspaceId: WORK_A }])
    expect(plan.skillUpdates).toEqual([{ skillId: 'sk_1', workspaceId: WORK_A }])
    expect(plan.unresolvedAccess).toEqual([])
    expect(plan.unresolvedSkills).toEqual([])
  })

  it('[SKWS-AC-3] a skill workspace and an agent workspace that differ are not written', () => {
    const plan = planSkillWorkspaceAssignments(
      [{ skillId: 'sk_1', workspaceId: WORK_A }],
      [{ agentId: AGENT, skillId: 'sk_1' }],
      [{ agentId: AGENT, workspaceId: WORK_B }],
    )
    expect(plan.accessUpdates).toEqual([])
    expect(plan.skillUpdates).toEqual([])
    expect(plan.unresolvedAccess).toEqual([
      {
        agentId: AGENT,
        skillId: 'sk_1',
        reason: `skill workspace ${WORK_A} and agent workspace ${WORK_B} differ`,
      },
    ])
  })

  it('[SKWS-AC-3] a skill granted in two workspaces is reported, not given one of them', () => {
    const plan = planSkillWorkspaceAssignments(
      [{ skillId: 'sk_shared' }],
      [
        { agentId: 'agent_a', skillId: 'sk_shared' },
        { agentId: 'agent_b', skillId: 'sk_shared' },
      ],
      [
        { agentId: 'agent_a', workspaceId: WORK_A },
        { agentId: 'agent_b', workspaceId: WORK_B },
      ],
    )
    expect(plan.skillUpdates).toEqual([])
    expect(plan.unresolvedSkills[0]?.skillId).toBe('sk_shared')
    expect(plan.unresolvedSkills[0]?.reason).toContain('2 workspaces')
    expect(plan.accessUpdates.map((row) => row.workspaceId).sort()).toEqual([WORK_A, WORK_B])
  })

  it('[SKWS-AC-3] a second run assigns nothing more', async () => {
    const rows = {
      skills: [{ skillId: 'sk_1' }, { skillId: 'sk_open' }],
      agent_skill_access: [
        { agentId: AGENT, skillId: 'sk_1' },
        { agentId: 'agent_other', skillId: 'sk_open' },
      ],
      agents: [{ agentId: AGENT, workspaceId: WORK_A }, { agentId: 'agent_other', workspaceId: null }],
    }
    const db = memoryDb(rows)
    await migration.up(db as any)
    const afterFirst = snapshot(rows)
    await migration.up(db as any)
    expect(snapshot(rows)).toEqual(afterFirst)
    expect(rows.skills.find((row) => row.skillId === 'sk_1')?.workspaceId).toBe(WORK_A)
    expect(rows.agent_skill_access.find((row) => row.skillId === 'sk_1')?.workspaceId).toBe(WORK_A)
    expect(rows.skills.find((row) => row.skillId === 'sk_open')?.workspaceId).toBeUndefined()
    expect(rows.agent_skill_access.find((row) => row.skillId === 'sk_open')?.workspaceId).toBeUndefined()
  })
})

function snapshot(rows: { skills: any[]; agent_skill_access: any[]; agents: any[] }) {
  return JSON.parse(JSON.stringify(rows))
}

function memoryDb(rows: { skills: any[]; agent_skill_access: any[]; agents: any[] }) {
  const tables: Record<string, any[]> = rows
  return {
    collection(name: string) {
      const table = tables[name] ?? []
      return {
        find(filter: Record<string, unknown> = {}) {
          return { toArray: async () => table.filter((row) => matches(row, filter)).map((row) => ({ ...row })) }
        },
        async updateOne(filter: Record<string, unknown>, update: { $set: Record<string, unknown> }) {
          const row = table.find((candidate) => matches(candidate, filter))
          if (!row) return { modifiedCount: 0 }
          Object.assign(row, update.$set)
          return { modifiedCount: 1 }
        },
      }
    },
  }
}

function matches(row: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or') {
      if (!(value as Array<Record<string, unknown>>).some((branch) => matches(row, branch))) return false
      continue
    }
    if (value && typeof value === 'object' && '$exists' in (value as object)) {
      const exists = Object.prototype.hasOwnProperty.call(row, key)
      if (exists !== (value as { $exists: boolean }).$exists) return false
      continue
    }
    if (value && typeof value === 'object' && '$in' in (value as object)) {
      if (!(value as { $in: unknown[] }).$in.includes(row[key])) return false
      continue
    }
    if (value && typeof value === 'object' && '$regex' in (value as object)) {
      const pattern = (value as { $regex: string }).$regex
      if (typeof row[key] !== 'string' || !new RegExp(pattern).test(row[key] as string)) return false
      continue
    }
    if (row[key] !== value) return false
  }
  return true
}
