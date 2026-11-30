/**
 * project.set-channel-project — Associate or disassociate a channel with a project
 *
 * A project is a project node of the channel's workspace tree (UTT-REQ-1,
 * UTT-REQ-2); the prompt of a linked conversation receives that node's
 * context (UTT-REQ-5).
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import { canAccessWorkspace } from '../../../auth/workspace-access'
import { findProjectNode } from '../../../services/tree-task-port'

interface SetChannelProjectData {
  channelId: string
  projectId?: string | null
}

/** @spec UTT-REQ-1, UTT-REQ-5 */
export function createSetChannelProjectHandler(db: Db) {
  return async function setChannelProject(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as SetChannelProjectData
    const { channelId, projectId } = data

    if (!channelId) {
      throw new HandlerError('MISSING_CHANNEL_ID', 'channelId is required')
    }

    const channels = db.collection('channels')

    const channel = await channels.findOne({ channelId }, { projection: { userId: 1, workspaceId: 1 } })
    if (!channel) {
      throw new HandlerError('CHANNEL_NOT_FOUND', 'Channel not found')
    }
    if (channel.userId !== ctx.userId) {
      throw new HandlerError('FORBIDDEN', 'Not your channel')
    }

    if (projectId) {
      const workspaceId = channel.workspaceId as string
      if (!(await canAccessWorkspace(db, ctx.userId, workspaceId))) {
        throw new HandlerError('FORBIDDEN', 'No access to this workspace')
      }
      // The project lives in the conversation's own workspace (engineering principle 6).
      if (!(await findProjectNode(db, workspaceId, projectId))) {
        throw new HandlerError('PROJECT_NOT_FOUND', 'Project not found')
      }
      await channels.updateOne({ channelId }, { $set: { projectId } })
      console.log(`✅ Associated channel ${channelId} with project ${projectId}`)
    } else {
      await channels.updateOne({ channelId }, { $unset: { projectId: '' } })
      console.log(`✅ Disassociated channel ${channelId} from project`)
    }

    return { ok: true }
  }
}
