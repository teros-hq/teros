import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import type { Db } from 'mongodb'
import type { UserService } from '../../../auth/user-service'
import { loadUserBillingDetail } from './_user-usage'

interface GetUserDetailData {
  targetUserId: string
}

export function createGetUserDetailHandler(userService: UserService, db: Db) {
  return async function getUserDetail(ctx: WsHandlerContext, rawData: unknown) {
    const caller = await userService.getByUserId(ctx.userId)
    if (caller?.role !== 'admin' && caller?.role !== 'super') {
      throw new HandlerError('FORBIDDEN', 'Admin privileges required')
    }

    const { targetUserId } = (rawData ?? {}) as GetUserDetailData
    if (!targetUserId) {
      throw new HandlerError('MISSING_FIELDS', 'targetUserId is required')
    }

    const [agentsCount, workspacesCount, usageResult, accountDetail] = await Promise.all([
      db.collection('agents').countDocuments({ ownerId: targetUserId }),
      db.collection('workspaces').countDocuments({ ownerId: targetUserId }),
      db.collection('llm_usage').aggregate([
        { $match: { userId: targetUserId } },
        { $group: { _id: null, totalCost: { $sum: '$costTotal' }, totalTokens: { $sum: '$totalTokens' } } },
      ]).toArray(),
      loadUserBillingDetail(db, targetUserId),
    ])

    const totalCost = usageResult[0]?.totalCost ?? 0
    const totalTokens = usageResult[0]?.totalTokens ?? 0

    return {
      userId: targetUserId,
      stats: {
        agents: agentsCount,
        workspaces: workspacesCount,
        totalCost,
        totalTokens,
      },
      ...accountDetail,
    }
  }
}
