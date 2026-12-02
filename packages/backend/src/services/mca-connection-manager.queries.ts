/**
 * MCA Connection Manager — Query Dispatcher
 *
 * Dispatches query_conversations requests to handleConversationAction. The
 * board actions of the two retired board apps are gone (UTT-REQ-12).
 */

import { reportError } from '../lib/observability';
import type { QueryHandlerContext, ActiveConnection } from './mca-connection-manager.types';
import { handleConversationAction } from './mca-connection-manager.queries-conversations';

export async function handleQueryConversations(
  ctx: QueryHandlerContext,
  appId: string,
  connection: ActiveConnection,
  requestId: string,
  action: string,
  params: Record<string, unknown>,
): Promise<void> {
  console.log(`[McaConnectionManager] query_conversations (${action}) from ${appId}`);

  // Extract agentId hint from params (`agentId`, or `callerAgentId` when
  // `agentId` names another agent). Check both.
  const agentIdHint = (params as any)?.agentId as string | undefined
    ?? (params as any)?.callerAgentId as string | undefined;
  const effectiveAgentId = await ctx.resolveEffectiveAgentId(connection, agentIdHint);
  console.log(`[McaConnectionManager] query_conversations effectiveAgentId=${effectiveAgentId} agentIdHint=${agentIdHint} (currentAgentId=${connection.currentAgentId})`);

  if (!ctx.channelManager) {
    ctx.send(appId, {
      type: 'query_conversations_result',
      requestId,
      action,
      data: null,
      error: 'ChannelManager not available',
    });
    return;
  }

  // Resolve real userId: if ownerId is a workspace, look up the workspace owner
  let userId = connection.ownerId;
  if (userId?.startsWith('ws_') || userId?.startsWith('work_')) {
    const workspace = await ctx.db.collection('workspaces').findOne({ workspaceId: userId } as any);
    if ((workspace as any)?.ownerId) {
      userId = (workspace as any).ownerId;
    }
  }

  try {
    const data = await handleConversationAction(ctx, action, params, userId, effectiveAgentId, connection);

    ctx.send(appId, {
      type: 'query_conversations_result',
      requestId,
      action,
      data,
    });
  } catch (error) {
    console.error(`[McaConnectionManager] Error in query_conversations (${action}):`, error);
    reportError(error, { area: 'mca-query-conversations', extra: { appId, action } });
    ctx.send(appId, {
      type: 'query_conversations_result',
      requestId,
      action,
      data: null,
      error: error instanceof Error ? error.message : 'Query failed',
    });
  }
}
