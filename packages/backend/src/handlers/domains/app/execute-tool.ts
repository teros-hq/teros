/**
 * app.execute-tool — Execute a tool directly (without agent/LLM)
 *
 * Used by frontend UI views (Tasks, Calendar, etc.) to interact with MCAs directly.
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import { reportedMcaId, type WsHandlerContext } from '@teros/shared'
import type { McaService } from '../../../services/mca-service'
import type { McaManager } from '../../../services/mca-manager'
import type { WorkspaceService } from '../../../services/workspace-service'
import type { PubSubService } from '../../../services/pubsub-service'
import type { Db } from 'mongodb'
import { getTodoChangeNotifier, isTodoNodeWrite } from '../../../services/todo-change-notifier'

interface ExecuteToolData {
  requestId?: string
  appId: string
  tool: string
  input?: Record<string, any>
  /** A call from an Agent App UI. @spec AAUI-REQ-3 */
  origin?: { kind?: unknown; mount?: unknown; component?: unknown }
}

/** The origin of a UI call, kept only when well formed. @spec AAUI-REQ-3 */
function uiOrigin(origin: ExecuteToolData['origin']): { kind: 'ui'; mount?: string; component?: string } | undefined {
  if (!origin || origin.kind !== 'ui') return undefined
  return {
    kind: 'ui',
    ...(typeof origin.mount === 'string' ? { mount: origin.mount } : {}),
    ...(typeof origin.component === 'string' ? { component: origin.component } : {}),
  }
}

async function userHasAppAccess(
  mcaService: McaService,
  workspaceService: WorkspaceService | undefined,
  userId: string,
  appId: string,
): Promise<boolean> {
  const app = await mcaService.getApp(appId)
  if (!app) return false
  if (workspaceService) {
    return workspaceService.canAccess(app.ownerId, userId)
  }
  return false
}

async function getExecutionContext(
  mcaService: McaService,
  userId: string,
  appId: string,
): Promise<{ userId: string; workspaceId: string } | null> {
  const app = await mcaService.getApp(appId)
  if (!app) return null
  return { userId, workspaceId: app.ownerId }
}

export function createExecuteToolHandler(
  mcaService: McaService,
  mcaManager: McaManager | null,
  workspaceService?: WorkspaceService,
  _pubSubService?: PubSubService | null,
  db?: Db,
) {
  return async function executeTool(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as ExecuteToolData
    const { requestId, appId, tool, input = {} } = data
    const origin = uiOrigin(data.origin)

    if (!appId) {
      throw new HandlerError('MISSING_APP_ID', 'appId is required')
    }
    if (!tool) {
      throw new HandlerError('MISSING_TOOL', 'tool name is required')
    }
    if (!mcaManager) {
      throw new HandlerError('MCA_UNAVAILABLE', 'MCA system is not available')
    }

    const hasAccess = await userHasAppAccess(mcaService, workspaceService, ctx.userId, appId)
    if (!hasAccess) {
      throw new HandlerError('ACCESS_DENIED', `You don't have access to app ${appId}`)
    }

    const app = await mcaService.getApp(appId)
    if (!app) {
      throw new HandlerError('APP_NOT_FOUND', `App ${appId} not found`)
    }

    // ──────────────────────────────────────────────────────────────────────
    // MUW-REQ-12/13 (UI path): the caller must see the app, and inside a
    // conversation the per-conversation rule applies — shared conversation →
    // shared apps only; personal conversation → shared + the creator's own.
    // ──────────────────────────────────────────────────────────────────────
    if (!mcaService.isAppVisibleTo(app, ctx.userId)) {
      throw new HandlerError('ACCESS_DENIED', `You don't have access to app ${appId}`)
    }
    const gateChannelId = (input as Record<string, any>)?.channelId
    if (gateChannelId && (await mcaService.isAppBlockedInChannel(app, gateChannelId))) {
      throw new HandlerError(
        'PERSONAL_APP_BLOCKED',
        'This personal app cannot be used in this conversation (shared conversations only run shared apps).',
      )
    }

    const context = await getExecutionContext(mcaService, ctx.userId, appId)
    if (!context) {
      throw new HandlerError('APP_NOT_FOUND', `App ${appId} not found`)
    }

    const fullToolName = `${app.name}_${tool}`
    console.log(`[app.execute-tool] Executing ${fullToolName} for user ${ctx.userId} (app: ${appId})`)

    // Extract channelId from input (e.g. terminal window passes it for streaming)
    // and forward it to the execution context so MCAs can use it for callbacks.
    const { channelId: inputChannelId, ...toolInput } = input as Record<string, any>

    const result = await mcaManager.executeTool(fullToolName, toolInput, {
      appId,
      userId: context.userId,
      workspaceId: context.workspaceId,
      ...(inputChannelId ? { channelId: inputChannelId } : {}),
      // UI path: windows parse the raw JSON (no LLM context). The 200K
      // truncation guard is for LLM prompts — here it would cut a large
      // get-tree payload mid-JSON and the window would silently render an
      // empty tree (2026-10-24 incident: 396-node tree, ~260K chars).
      skipTruncation: true,
      ...(origin ? { origin } : {}),
    })

    let output: any
    try {
      output = JSON.parse(result.output)
    } catch {
      output = result.output
    }

    console.log(`[app.execute-tool] Tool executed: ${fullToolName} (success: ${!result.isError})`)

    // A todo node write is announced by TodoChangeNotifier (TODOCN-REQ-1).
    // Reads are not: a read-triggered refresh reloads the tree and loops.
    // The Station's replacement of the Tasks app counts as it (AASTN-REQ-18).
    const notifier = getTodoChangeNotifier()
    if (notifier && !result.isError && reportedMcaId(app.mcaId) === 'mca.teros.todo-list' && isTodoNodeWrite(tool)) {
      let nodeId: string | undefined
      let parentId: string | null | undefined
      let node: Record<string, unknown> | undefined
      if (typeof output === 'object' && output !== null) {
        const body = output as Record<string, unknown>
        const raw = body.node
        if (raw && typeof raw === 'object') node = raw as Record<string, unknown>
        nodeId = (node?.nodeId as string | undefined) ?? (body.nodeId as string | undefined)
        parentId = node?.parentId as string | null | undefined
      }
      await notifier.emit({
        workspaceId: context.workspaceId,
        action: tool,
        nodeId,
        parentId,
        node,
      })
    }

    return {
      requestId,
      appId,
      tool,
      success: !result.isError,
      result: output,
      mcaId: result.mcaId,
      // AAUI-REQ-3: the typed result and its text, for an Agent App UI.
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent, content: result.output }
        : {}),
    }
  }
}
