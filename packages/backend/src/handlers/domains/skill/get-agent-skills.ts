/**
 * skill.get-agent-skills — Enabled skills for one agent in one workspace.
 *
 * The workspace comes from the caller (the open workspace), the same way
 * skill.list does. The agent's document is not a substitute (SKWS-REQ-2).
 */

import type { Db } from 'mongodb'
import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import type { SkillService } from '../../../services/skill-service'
import { SKILL_WORKSPACE_REQUIRED } from '../../../services/skill-service'
import { canAccessAgent, canAccessWorkspace } from '../../../auth/workspace-access'

interface GetAgentSkillsData {
  agentId: string
  workspaceId: string
}

/**
 * @spec SKWS-REQ-1
 * @spec SKWS-REQ-2
 */
export function createGetAgentSkillsHandler(skillService: SkillService, db: Db) {
  return async function getAgentSkills(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as GetAgentSkillsData
    const { agentId, workspaceId } = data

    if (!agentId) {
      throw new HandlerError('MISSING_AGENT_ID', 'agentId is required')
    }

    if (typeof workspaceId !== 'string' || workspaceId.trim() === '') {
      throw new HandlerError('MISSING_WORKSPACE_ID', SKILL_WORKSPACE_REQUIRED)
    }

    const scope = workspaceId.trim()

    if (!(await canAccessWorkspace(db, ctx.userId, scope))) {
      throw new HandlerError('FORBIDDEN_WORKSPACE', `No access to workspace ${scope}`)
    }

    if (!(await canAccessAgent(db, ctx.userId, agentId))) {
      throw new HandlerError('FORBIDDEN_AGENT', `No access to agent ${agentId}`)
    }

    const skills = await skillService.getAgentSkills(agentId, scope)

    return { skills }
  }
}
