import type { Db } from 'mongodb'
import type { Migration } from './types.js'

/**
 * Skills and skill grants that predate a required workspaceId.
 *
 * A row is assigned a workspace only when one value is unambiguous:
 * an access row takes the skill's workspace, or the agent's single
 * workspace, and only when those two do not disagree. A skill document
 * takes the one workspace named by its grants, or the one workspace of
 * the agents it is granted to. Anything else is reported and left unset.
 * A second run finds those rows already set and writes nothing (SKWS-REQ-3).
 *
 * `down` cannot unset the field. An assigned value cannot be told apart
 * from one that was stored originally.
 *
 * @spec SKWS-REQ-3
 */

export interface SkillWorkspaceSource {
  skillId: string
  workspaceId?: unknown
}

export interface AccessWorkspaceSource {
  agentId: string
  skillId: string
  workspaceId?: unknown
}

export interface AgentWorkspaceSource {
  agentId: string
  workspaceId?: unknown
}

export interface SkillWorkspacePlan {
  skillUpdates: Array<{ skillId: string; workspaceId: string }>
  accessUpdates: Array<{ agentId: string; skillId: string; workspaceId: string }>
  unresolvedSkills: Array<{ skillId: string; reason: string }>
  unresolvedAccess: Array<{ agentId: string; skillId: string; reason: string }>
}

/** A non-empty string workspace id, or null when the value cannot be one. */
export function workspaceIdOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * Plan workspace assignments for skill documents and access rows.
 * Rows that already have a workspace are left out of the updates.
 *
 * @spec SKWS-REQ-3
 */
export function planSkillWorkspaceAssignments(
  skills: SkillWorkspaceSource[],
  access: AccessWorkspaceSource[],
  agents: AgentWorkspaceSource[],
): SkillWorkspacePlan {
  const skillById = new Map<string, string | null>()
  for (const skill of skills) {
    if (!skill.skillId) continue
    skillById.set(skill.skillId, workspaceIdOrNull(skill.workspaceId))
  }

  const agentById = new Map<string, string | null>()
  for (const agent of agents) {
    if (!agent.agentId) continue
    agentById.set(agent.agentId, workspaceIdOrNull(agent.workspaceId))
  }

  const accessUpdates: SkillWorkspacePlan['accessUpdates'] = []
  const unresolvedAccess: SkillWorkspacePlan['unresolvedAccess'] = []
  const accessWorkspace = new Map<string, string | null>()

  for (const row of access) {
    const key = `${row.agentId}\0${row.skillId}`
    const current = workspaceIdOrNull(row.workspaceId)
    if (current) {
      accessWorkspace.set(key, current)
      continue
    }
    if (!row.agentId || !row.skillId) {
      unresolvedAccess.push({
        agentId: row.agentId ?? '',
        skillId: row.skillId ?? '',
        reason: 'access row has no agentId or skillId',
      })
      accessWorkspace.set(key, null)
      continue
    }

    const skillWs = skillById.get(row.skillId) ?? null
    const agentWs = agentById.has(row.agentId) ? agentById.get(row.agentId) ?? null : null
    if (skillWs && agentWs && skillWs !== agentWs) {
      unresolvedAccess.push({
        agentId: row.agentId,
        skillId: row.skillId,
        reason: `skill workspace ${skillWs} and agent workspace ${agentWs} differ`,
      })
      accessWorkspace.set(key, null)
      continue
    }
    const chosen = skillWs ?? agentWs
    if (!chosen) {
      unresolvedAccess.push({
        agentId: row.agentId,
        skillId: row.skillId,
        reason: 'skill has no workspace and the agent has no single workspace',
      })
      accessWorkspace.set(key, null)
      continue
    }
    accessUpdates.push({ agentId: row.agentId, skillId: row.skillId, workspaceId: chosen })
    accessWorkspace.set(key, chosen)
  }

  const skillUpdates: SkillWorkspacePlan['skillUpdates'] = []
  const unresolvedSkills: SkillWorkspacePlan['unresolvedSkills'] = []

  for (const skill of skills) {
    if (!skill.skillId) {
      unresolvedSkills.push({ skillId: '', reason: 'skill has no skillId' })
      continue
    }
    if (workspaceIdOrNull(skill.workspaceId)) continue

    const grants = access.filter((row) => row.skillId === skill.skillId)
    const fromGrants = unique(
      grants.map((row) => accessWorkspace.get(`${row.agentId}\0${row.skillId}`) ?? null),
    )
    if (fromGrants.length === 1) {
      skillUpdates.push({ skillId: skill.skillId, workspaceId: fromGrants[0]! })
      continue
    }
    if (fromGrants.length > 1) {
      unresolvedSkills.push({
        skillId: skill.skillId,
        reason: `grants name ${fromGrants.length} workspaces`,
      })
      continue
    }

    const fromAgents = unique(grants.map((row) => agentById.get(row.agentId) ?? null))
    if (fromAgents.length === 1) {
      skillUpdates.push({ skillId: skill.skillId, workspaceId: fromAgents[0]! })
      continue
    }
    if (fromAgents.length > 1) {
      unresolvedSkills.push({
        skillId: skill.skillId,
        reason: `granted agents live in ${fromAgents.length} workspaces`,
      })
      continue
    }
    unresolvedSkills.push({
      skillId: skill.skillId,
      reason: 'no grant workspace and no agent workspace',
    })
  }

  return { skillUpdates, accessUpdates, unresolvedSkills, unresolvedAccess }
}

function unique(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))]
}

const missingWorkspace = {
  $or: [
    { workspaceId: { $exists: false } },
    { workspaceId: null },
    { workspaceId: '' },
    { workspaceId: { $regex: '^\\s+$' } },
  ],
}

const migration: Migration = {
  description:
    'Assign workspaceId on skill and agent_skill_access rows only when one workspace is unambiguous. Report the rest.',

  async up(db: Db): Promise<void> {
    const skills = await db
      .collection('skills')
      .find({}, { projection: { skillId: 1, workspaceId: 1 } })
      .toArray()
    const access = await db
      .collection('agent_skill_access')
      .find({}, { projection: { agentId: 1, skillId: 1, workspaceId: 1 } })
      .toArray()
    const agentIds = [...new Set(access.map((row) => row.agentId).filter((id) => typeof id === 'string' && id !== ''))]
    const agents = agentIds.length === 0
      ? []
      : await db
          .collection('agents')
          .find({ agentId: { $in: agentIds } }, { projection: { agentId: 1, workspaceId: 1 } })
          .toArray()

    const plan = planSkillWorkspaceAssignments(
      skills.map((row) => ({ skillId: String(row.skillId ?? ''), workspaceId: row.workspaceId })),
      access.map((row) => ({
        agentId: String(row.agentId ?? ''),
        skillId: String(row.skillId ?? ''),
        workspaceId: row.workspaceId,
      })),
      agents.map((row) => ({ agentId: String(row.agentId ?? ''), workspaceId: row.workspaceId })),
    )

    for (const update of plan.accessUpdates) {
      await db.collection('agent_skill_access').updateOne(
        { agentId: update.agentId, skillId: update.skillId, ...missingWorkspace },
        { $set: { workspaceId: update.workspaceId } },
      )
    }
    for (const update of plan.skillUpdates) {
      await db.collection('skills').updateOne(
        { skillId: update.skillId, ...missingWorkspace },
        { $set: { workspaceId: update.workspaceId } },
      )
    }

    console.log(
      `[Migration 20261207_003] assigned workspaceId on ${plan.skillUpdates.length} skill(s) and ${plan.accessUpdates.length} access row(s)`,
    )
    if (plan.unresolvedSkills.length > 0 || plan.unresolvedAccess.length > 0) {
      console.error(
        '[Migration 20261207_003] skill rows left without a workspace (not guessed):',
        JSON.stringify({ skills: plan.unresolvedSkills, access: plan.unresolvedAccess }),
      )
    }
  },

  async down(): Promise<void> {
    console.log(
      '[Migration 20261207_003] down does not unset workspaceId. Assigned values cannot be told apart from ones that were already set.',
    )
  },
}

export default migration
