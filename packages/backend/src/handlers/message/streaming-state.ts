/**
 * Streaming State Manager
 *
 * Manages state during LLM streaming responses, tracking text and tool messages.
 * 
 * IMPORTANT: Supports multiple concurrent tool calls using a Map keyed by toolCallId.
 * This is necessary because the LLM can return multiple tool_use blocks in a single response,
 * and we need to track each one independently to update the correct message when it completes.
 */

import type { Message, UserId } from '@teros/shared';
import { redactMessageForViewer } from '../../auth/redact-messages';
import type { ChannelManager } from '../../services/channel-manager';
import type { EventHandler } from '../event-handler';

/**
 * Represents a single tool call being tracked
 */
interface TrackedToolCall {
  messageId: string;
  toolCallId: string;
  toolName: string;
  mcaId?: string;
  /** The installed app that serves the tool (AAUI-REQ-7: its inline renderer). */
  appId?: string;
  input?: Record<string, any>;
}

type ToolStatus = 'running' | 'pending_permission' | 'pending_user_input';

export interface UpdateToolStatusOptions {
  toolCallId?: string;
  /** Bypass channel for callers that already resolved the binding via `McaToolExecutor.getToolCallContext`. */
  messageId?: string;
  /** Bypass companion to `messageId`: display name from the executor's stable map. */
  toolName?: string;
  permissionRequestId?: string;
  appId?: string;
  irreversible?: boolean;
  /** Inline user form (request-user-input) — set with status 'pending_user_input'. */
  formRequestId?: string;
  /** Workspace where the tool was invoked. Persisted alongside appId so
   *  restored executions target the exact workspace-scoped app instance
   *  instead of re-resolving by name (incident-2026-08-14). */
  workspaceId?: string;
}

export interface ToolCallInput {
  toolCallId: string;
  toolName: string;
  mcaId?: string;
  appId?: string;
  input?: Record<string, any>;
}

export interface StreamingState {
  currentTextMessageId: string | null;
  currentTextContent: string;
  /** Map of active tool calls keyed by toolCallId */
  activeToolCalls: Map<string, TrackedToolCall>;
  savedMessages: Array<{ messageId: string; type: string }>;
  lastContentType: 'text' | 'tool' | null;
  /** Pre-reserved id for the first bubble of the turn; shared with `PromptInput.assistantTurnId`. */
  pendingSeedId: string | null;
  /** MUW-F1: the turn's seed ID, preserved for the entire turn (unlike pendingSeedId which is consumed by the first bubble). Stamped on every channel message for redaction linkage. */
  turnId: string | null;
}

export interface StreamingStateDeps {
  channelManager: ChannelManager;
  channelId: string;
  agentId: string;
  broadcastToChannel: BroadcastToChannel;
  /** Sender info for assistant messages */
  agentSender?: { type: 'agent'; id: string; name: string };
  /** EventHandler for emitting observer events (channel_permission, etc.) */
  eventHandler?: EventHandler;
  /** Mirror toolCallId → messageId in McaToolExecutor's stable store to survive concurrent closure rebinds. */
  trackToolCall?: (toolCallId: string, messageId: string, toolName: string) => void;
  untrackToolCall?: (toolCallId: string) => void;
  /** Announce the owner's exact unread count after a text reply is saved (CHAN-REQ-5). */
  announceUnread: (channelId: string) => Promise<void>;
}

/**
 * TER-321 invariant: each call to `processAgentResponse` MUST create its
 * own state instance — sharing would re-introduce the cross-session race
 * that TER-321/267 fixed.
 */
export function createStreamingState(assistantTurnSeedId?: string): StreamingState {
  return {
    currentTextMessageId: null,
    currentTextContent: '',
    activeToolCalls: new Map(),
    savedMessages: [],
    lastContentType: null,
    pendingSeedId: assistantTurnSeedId ?? null,
    // MUW-F1: preserve the seed for the entire turn so every bubble gets stamped.
    turnId: assistantTurnSeedId ?? null,
  };
}

// ---------------------------------------------------------------------------
// Layered helpers — TER-351
// ---------------------------------------------------------------------------
// `updateToolStatus` mixes 4 concerns: state lookup (Map), DB persist, WS
// broadcast, and optional observer event. Each is a separate, testable layer.
// `updateToolStatus` is the orchestrator that composes them in the right order.

/** Shape returned by `buildToolStatusContent`. Used as both the DB write payload
 * and the basis of the broadcast event. */
export interface ToolStatusContent {
  type: 'tool_execution';
  toolCallId: string;
  toolName: string;
  mcaId?: string;
  input?: Record<string, any>;
  status: 'pending' | 'pending_permission' | 'pending_user_input' | 'running' | 'completed' | 'failed';
  permissionRequestId?: string;
  appId?: string;
  permissionRequestedAt?: string;
  irreversible?: boolean;
  formRequestId?: string;
  formRequestedAt?: string;
  /** Workspace where the tool was invoked — persisted for exact restoration
   *  (incident-2026-08-14). Only set when status = 'pending_permission'. */
  workspaceId?: string;
}

interface ToolStatusOptions {
  toolCallId?: string;
  permissionRequestId?: string;
  appId?: string;
  irreversible?: boolean;
  formRequestId?: string;
  workspaceId?: string;
}

/**
 * Pure builder: produces the persisted content + permissionRequestedAt timestamp
 * (only when status = 'pending_permission').
 */
export function buildToolStatusContent(
  tool: { toolCallId: string; toolName: string; mcaId?: string; input?: Record<string, any> },
  status: ToolStatusContent['status'],
  options: ToolStatusOptions | undefined,
  now: Date = new Date(),
): { content: ToolStatusContent; permissionRequestedAt?: string } {
  const content: ToolStatusContent = {
    type: 'tool_execution',
    toolCallId: tool.toolCallId,
    toolName: tool.toolName,
    mcaId: tool.mcaId,
    input: tool.input,
    status,
  };
  let permissionRequestedAt: string | undefined;
  if (status === 'pending_permission' && options) {
    if (options.permissionRequestId) content.permissionRequestId = options.permissionRequestId;
    if (options.appId) content.appId = options.appId;
    if (options.irreversible) content.irreversible = true;
    if (options.workspaceId) content.workspaceId = options.workspaceId;
    permissionRequestedAt = now.toISOString();
    content.permissionRequestedAt = permissionRequestedAt;
  }
  if (status === 'pending_user_input' && options?.formRequestId) {
    content.formRequestId = options.formRequestId;
    content.formRequestedAt = now.toISOString();
  }
  return { content, permissionRequestedAt };
}

/**
 * Builds the WS chunk emitted to the channel when a tool's status changes.
 * Pure — no side effects.
 */
export function buildToolStatusChunk(args: {
  channelId: string;
  messageId: string;
  toolCallId: string;
  status: ToolStatusContent['status'];
  permissionRequestId?: string;
  appId?: string;
  permissionRequestedAt?: string;
  irreversible?: boolean;
  formRequestId?: string;
  workspaceId?: string;
  now?: number;
}): Record<string, any> {
  const includePermFields =
    args.status === 'pending_permission' && !!args.permissionRequestId;
  const includeFormFields =
    args.status === 'pending_user_input' && !!args.formRequestId;
  return {
    type: 'message_chunk',
    channelId: args.channelId,
    messageId: args.messageId,
    chunkType: 'tool_status_update',
    toolCallId: args.toolCallId,
    toolStatus: args.status,
    ...(includePermFields
      ? {
          permissionRequestId: args.permissionRequestId,
          appId: args.appId,
          ...(args.permissionRequestedAt ? { permissionRequestedAt: args.permissionRequestedAt } : {}),
          ...(args.irreversible ? { irreversible: true } : {}),
          ...(args.workspaceId ? { workspaceId: args.workspaceId } : {}),
        }
      : {}),
    ...(includeFormFields ? { formRequestId: args.formRequestId } : {}),
    timestamp: args.now ?? Date.now(),
  };
}

/**
 * DB persist layer. Pure delegation — kept as a function for testability
 * (swap channelManager mock in tests).
 */
export async function persistToolStatus(
  channelManager: ChannelManager,
  messageId: string,
  content: ToolStatusContent,
): Promise<void> {
  await channelManager.updateMessageContent(messageId, content);
}

/**
 * Field-level persist for the desynced-map case: writes only the status
 * transition (+ permission fields), leaving the toolName/mcaId/input that
 * were persisted at tool_call_start untouched. Used when the tool is absent
 * from THIS streamState — a full-content write would clobber those fields
 * with blanks.
 */
export async function persistToolStatusFields(
  channelManager: ChannelManager,
  messageId: string,
  content: ToolStatusContent,
): Promise<void> {
  const fields: Record<string, any> = { status: content.status };
  if (content.permissionRequestId) fields.permissionRequestId = content.permissionRequestId;
  if (content.appId) fields.appId = content.appId;
  if (content.permissionRequestedAt) fields.permissionRequestedAt = content.permissionRequestedAt;
  if (content.irreversible) fields.irreversible = true;
  if (content.workspaceId) fields.workspaceId = content.workspaceId;
  if (content.formRequestId) fields.formRequestId = content.formRequestId;
  if (content.formRequestedAt) fields.formRequestedAt = content.formRequestedAt;
  await channelManager.updateMessageContentFields(messageId, fields);
}

/**
 * Observer notification layer — emits `channel_permission` event to the parent
 * channel when the executing channel has an `originChannelId` (a conversation
 * created by delegation before APO-REQ-3; no new channel gets one). Errors are logged but never propagate (fire-and-forget).
 */
export async function notifyObserverPermission(args: {
  channelManager: ChannelManager;
  eventHandler: EventHandler;
  channelId: string;
  toolName: string;
  appId?: string;
  permissionRequestId?: string;
}): Promise<void> {
  try {
    const channel = await args.channelManager.getChannel(args.channelId);
    const observerChannelId = channel?.originChannelId;
    if (!observerChannelId) return;
    const observedChannelName = channel?.metadata?.name || args.channelId;
    await args.eventHandler.handleScheduledEvent({
      channelId: observerChannelId,
      message: `${observedChannelName} needs approval for: ${args.toolName}`,
      eventType: 'channel_permission',
      metadata: {
        observedChannelId: args.channelId,
        observedChannelName,
        toolName: args.toolName,
        appId: args.appId,
        permissionRequestId: args.permissionRequestId,
      },
    });
    console.log(`🔔 channel_permission event sent to observer channel ${observerChannelId}`);
  } catch (err) {
    console.error('[StreamingState] Error sending channel_permission event:', err);
  }
}

/**
 * True when a tool output is the v4 `permission_requested` awaiting-user
 * marker (McaToolExecutor.enforcePermissionPolicy). Defensive: any non-JSON
 * or non-object output is simply "not the marker".
 * @spec PERMB-REQ-2
 */
export function isPermissionRequestedMarker(output: string | undefined): boolean {
  if (!output) return false;
  try {
    const parsed = JSON.parse(output);
    return !!parsed && typeof parsed === 'object' && parsed.status === 'permission_requested';
  } catch {
    return false;
  }
}

/**
 * Creates streaming state helpers for completing messages
 */
export function createStreamingHelpers(state: StreamingState, deps: StreamingStateDeps) {
  const {
    channelManager,
    channelId,
    agentId,
    broadcastToChannel,
    agentSender,
    eventHandler,
    trackToolCall,
    untrackToolCall,
  } = deps;

  /**
   * Handle __teros_message__ in tool output (multimedia messages)
   * This allows MCAs to send rich media (images, audio, video, files, html) to the chat
   */
  async function handleTerosMessage(output?: string): Promise<void> {
    if (!output) return;

    try {
      const outputData = JSON.parse(output);
      if (!outputData.__teros_message__) return;

      const mediaMsg = outputData.__teros_message__;
      const mediaMessageId = channelManager.createMessageId();

      // Build the appropriate content based on type
      let mediaContent: any;
      switch (mediaMsg.type) {
        case 'image':
          mediaContent = {
            type: 'image',
            url: mediaMsg.url,
            caption: mediaMsg.caption,
            width: mediaMsg.width,
            height: mediaMsg.height,
            mimeType: mediaMsg.mimeType,
          };
          break;
        case 'audio':
          mediaContent = {
            type: 'audio',
            url: mediaMsg.url,
            caption: mediaMsg.caption,
            duration: mediaMsg.duration,
            mimeType: mediaMsg.mimeType,
          };
          break;
        case 'video':
          mediaContent = {
            type: 'video',
            url: mediaMsg.url,
            caption: mediaMsg.caption,
            duration: mediaMsg.duration,
            width: mediaMsg.width,
            height: mediaMsg.height,
            thumbnailUrl: mediaMsg.thumbnailUrl,
            mimeType: mediaMsg.mimeType,
          };
          break;
        case 'file':
          mediaContent = {
            type: 'file',
            url: mediaMsg.url,
            filename: mediaMsg.filename,
            caption: mediaMsg.caption,
            mimeType: mediaMsg.mimeType,
            size: mediaMsg.size,
            // FVU live mode (send-file tool): keep the volume reference so
            // "Abrir en FileViewer" works — without these the button silently
            // no-ops (handleOpenViewer returns early). Pattern of html_file.
            ...(mediaMsg.filePath ? { filePath: mediaMsg.filePath } : {}),
            ...(mediaMsg.workspaceId ? { workspaceId: mediaMsg.workspaceId } : {}),
          };
          break;
        case 'html':
          mediaContent = {
            type: 'html',
            html: mediaMsg.html,
            caption: mediaMsg.caption,
            height: mediaMsg.height,
          };
          break;
        case 'html_file':
          mediaContent = {
            type: 'html_file',
            filePath: mediaMsg.filePath,
            caption: mediaMsg.caption,
            workspaceId: mediaMsg.workspaceId,
          };
          break;
        case 'browser_live_view':
          mediaContent = {
            type: 'browser_live_view',
            sessionId: mediaMsg.sessionId,
            url: mediaMsg.url,
            caption: mediaMsg.caption,
          };
          break;
        default:
          console.warn(`[StreamingState] Unknown __teros_message__ type: ${mediaMsg.type}`);
          return;
      }

      const mediaMessage: Message = {
        messageId: mediaMessageId,
        channelId,
        role: 'assistant',
        agentId,
        sender: agentSender,
        content: mediaContent,
        timestamp: new Date().toISOString(),
        // MUW-F1: stamp turnId for redaction linkage across all bubbles of the turn.
        ...(state.turnId ? { turnId: state.turnId } : {}),
      };

      await channelManager.saveMessage(mediaMessage);
      broadcastToChannel(channelId, {
        type: 'message',
        channelId,
        message: mediaMessage,
      });

      state.savedMessages.push({ messageId: mediaMessageId, type: mediaMsg.type });
      console.log(`📎 Saved media message (${mediaMsg.type}): ${mediaMessageId}`);
    } catch (e) {
      // Not JSON or no __teros_message__, ignore silently
    }
  }

  /**
   * Get tracked tool call by toolCallId
   */
  function getToolCall(toolCallId: string): TrackedToolCall | undefined {
    return state.activeToolCalls.get(toolCallId);
  }

  return {
    /**
     * Complete and save current text message
     */
    async completeTextMessage(): Promise<void> {
      if (state.currentTextMessageId && state.currentTextContent.trim()) {
        const textMessage: Message = {
          messageId: state.currentTextMessageId,
          channelId,
          role: 'assistant',
          agentId,
          sender: agentSender,
          content: {
            type: 'text',
            text: state.currentTextContent,
          },
          timestamp: new Date().toISOString(),
          // MUW-F1: stamp turnId for redaction linkage across all bubbles of the turn.
          ...(state.turnId ? { turnId: state.turnId } : {}),
        };

        await channelManager.saveMessage(textMessage);
        broadcastToChannel(channelId, {
          type: 'message',
          channelId,
          message: textMessage,
        });

        state.savedMessages.push({ messageId: state.currentTextMessageId, type: 'text' });
        console.log(`📝 Saved text message: ${state.currentTextMessageId}`);
        // The sidebar count grows with each reply, not only at the end of the turn (CHAN-REQ-5).
        deps.announceUnread(channelId).catch((err) => {
          console.error('[streaming-state] Error announcing the unread count:', err);
        });
      }
      // Reset text state
      state.currentTextMessageId = null;
      state.currentTextContent = '';
    },

    /**
     * Update tool message status (e.g., from 'pending' to 'running' or 'pending_permission')
     * For 'pending_permission', also stores permissionRequestId and appId for reload recovery
     * 
     * @param toolCallId - The ID of the tool call to update (required for concurrent tool support)
     * @param status - The new status
     * @param options - Additional options for pending_permission status
     */
    async updateToolStatus(
      status: ToolStatus,
      options?: UpdateToolStatusOptions,
    ): Promise<void> {
      const toolCallId = options?.toolCallId;
      if (!toolCallId) {
        console.warn('[StreamingState] updateToolStatus called without toolCallId');
        return;
      }

      // The streamState tool map is per-turn and ephemeral: a reload/resume
      // (TER-267 isolation) can leave it empty while the tool is still tracked
      // by the longer-lived McaToolExecutor. `messageId` therefore falls back to
      // the value the caller already resolved via getToolCallContext — the
      // `options.messageId` "bypass channel". Without this, pending_permission
      // updates were silently dropped and the ControlsBar never appeared. TER-369.
      const trackedTool = state.activeToolCalls.get(toolCallId);
      const messageId = trackedTool?.messageId ?? options?.messageId;
      if (!messageId) {
        console.warn(
          '[StreamingState] updateToolStatus: no messageId (tool absent from streamState and no options.messageId)',
          { toolCallId, status },
        );
        return;
      }
      const target = {
        messageId,
        tool: {
          toolCallId,
          toolName: trackedTool?.toolName ?? options?.toolName ?? '',
          mcaId: trackedTool?.mcaId,
          input: trackedTool?.input,
        },
      };

      const { content, permissionRequestedAt } = buildToolStatusContent(
        target.tool,
        status,
        options,
      );

      if (trackedTool) {
        await persistToolStatus(channelManager, target.messageId, content);
      } else {
        // Desynced map: the long-lived ChannelWorker replays turns ≥2 through
        // the first turn's turnDriver, so the tool was registered in ANOTHER
        // turn's streamState (same frozen-dep disease as TER-386). A full
        // write here would clobber the record created at tool_call_start, but
        // skipping the persist (the old behavior) left the DB on 'pending'
        // forever: the permission widget never survived a reload and restart
        // restore couldn't find the request. Write just the status fields.
        await persistToolStatusFields(channelManager, target.messageId, content);
      }

      broadcastToChannel(
        channelId,
        buildToolStatusChunk({
          channelId,
          messageId: target.messageId,
          toolCallId: target.tool.toolCallId,
          status,
          permissionRequestId: options?.permissionRequestId,
          appId: options?.appId,
          permissionRequestedAt,
          irreversible: options?.irreversible,
          formRequestId: options?.formRequestId,
          workspaceId: options?.workspaceId,
        }),
      );
      console.log(
        `🔧 Updated tool ${target.tool.toolName || toolCallId} (${toolCallId}) status to: ${status}`,
      );

      if (status === 'pending_permission' && eventHandler) {
        await notifyObserverPermission({
          channelManager,
          eventHandler,
          channelId,
          toolName: target.tool.toolName,
          appId: options?.appId,
          permissionRequestId: options?.permissionRequestId,
        });

      }
    },

    /**
     * Complete and update a tool message by toolCallId
     * Updates the existing message with final status and output
     *
     * PERMB-REQ-2: when the completion carries the `permission_requested`
     * marker and the channel message is in `pending_permission`, the message
     * is left untouched — status and permission fields (permissionRequestId,
     * appId, irreversible, permissionRequestedAt, workspaceId, toolCallId)
     * stay as the ask persisted them, and nothing is broadcast that would flip
     * the card to completed. The marker still reaches the session store as the
     * tool part's output (MessageProcessor — not this function).
     * @spec PERMB-REQ-2
     * 
     * @param toolCallId - The ID of the tool call to complete
     * @param toolData - The completion data (status, output, error, duration)
     */
    async completeToolMessage(toolData: {
      toolCallId?: string;
      status: 'completed' | 'failed';
      output?: string;
      error?: string;
      duration?: number;
      attachments?: Array<{ url: string; mime: string; filename?: string }>;
      /** Already bounded by the caller (AAUI-REQ-7). */
      structuredContent?: unknown;
    }): Promise<void> {
      const toolCallId = toolData.toolCallId;
      if (!toolCallId) {
        console.warn('[StreamingState] completeToolMessage called without toolCallId');
        return;
      }
      const trackedTool = state.activeToolCalls.get(toolCallId);
      if (!trackedTool) {
        // tool_result for a turn we never owned — silent drop.
        return;
      }

      // PERMB-REQ-2: a pending request stays pending_permission in the record.
      if (isPermissionRequestedMarker(toolData.output)) {
        const current = await channelManager.getMessage(trackedTool.messageId);
        if ((current?.content as { status?: string } | undefined)?.status === 'pending_permission') {
          state.savedMessages.push({ messageId: trackedTool.messageId, type: 'tool_execution' });
          console.log(
            `🔧 Settled tool ${trackedTool.toolName} (${toolCallId}) with the permission marker — stays pending_permission`,
          );
          await handleTerosMessage(toolData.output);
          state.activeToolCalls.delete(toolCallId);
          if (untrackToolCall) untrackToolCall(toolCallId);
          return;
        }
      }

      const storedAttachments =
        toolData.status === 'completed'
          ? (toolData.attachments ?? []).filter((a) => !a.url.startsWith('data:'))
          : [];
      const toolMessage: Message = {
        messageId: trackedTool.messageId,
        channelId,
        role: 'assistant',
        agentId,
        sender: agentSender,
        content: {
          type: 'tool_execution',
          toolCallId: trackedTool.toolCallId,
          toolName: trackedTool.toolName,
          mcaId: trackedTool.mcaId,
          ...(trackedTool.appId ? { appId: trackedTool.appId } : {}),
          input: trackedTool.input,
          status: toolData.status,
          output: toolData.output,
          error: toolData.error,
          duration: toolData.duration,
          ...(toolData.structuredContent !== undefined
            ? { structuredContent: toolData.structuredContent }
            : {}),
          ...(storedAttachments.length > 0 ? { attachments: storedAttachments } : {}),
        },
        timestamp: new Date().toISOString(),
      };
      await channelManager.updateMessageContent(trackedTool.messageId, toolMessage.content);
      await broadcastAboutMessage(
        { channelManager, broadcastToChannel },
        channelId,
        trackedTool.messageId,
        { type: 'message', channelId, message: toolMessage },
        (stored) => ({
          type: 'message',
          channelId,
          message: redactMessageForViewer({ ...toolMessage, redacted: true, redactedBy: stored.redactedBy, redactedAt: stored.redactedAt }, false),
        }),
      );
      state.savedMessages.push({ messageId: trackedTool.messageId, type: 'tool_execution' });
      console.log(`🔧 Completed tool ${trackedTool.toolName} (${toolCallId}): ${toolData.status}`);
      await handleTerosMessage(toolData.output);

      state.activeToolCalls.delete(toolCallId);
      if (untrackToolCall) untrackToolCall(toolCallId);
    },

    /**
     * Expose handleTerosMessage for external use if needed
     */
    handleTerosMessage,

    /**
     * Get a tracked tool call by ID
     */
    getToolCall,

    /**
     * Start a new text message block
     */
    startTextMessage(): string {
      if (state.pendingSeedId) {
        state.currentTextMessageId = state.pendingSeedId;
        state.pendingSeedId = null;
      } else {
        state.currentTextMessageId = channelManager.createMessageId();
      }
      state.currentTextContent = '';
      console.log(`📝 New text message started: ${state.currentTextMessageId}`);
      return state.currentTextMessageId;
    },

    /**
     * Append text to current message
     */
    appendText(text: string): void {
      state.currentTextContent += text;
      state.lastContentType = 'text';
    },

    /**
     * Start a new tool message block
     * Saves immediately to DB with status 'pending' so the widget appears in the UI
     * Status will be updated to 'running' or 'pending_permission' after permission check
     * 
     * Now tracks multiple concurrent tool calls using a Map keyed by toolCallId.
     */
    async startToolMessage(toolCall: ToolCallInput | null): Promise<string> {
      let messageId: string;
      if (state.pendingSeedId) {
        messageId = state.pendingSeedId;
        state.pendingSeedId = null;
      } else {
        messageId = channelManager.createMessageId();
      }
      state.lastContentType = 'tool';

      if (toolCall) {
        state.activeToolCalls.set(toolCall.toolCallId, {
          messageId,
          toolCallId: toolCall.toolCallId,
          toolName: toolCall.toolName,
          mcaId: toolCall.mcaId,
          ...(toolCall.appId ? { appId: toolCall.appId } : {}),
          input: toolCall.input,
        });

        if (trackToolCall) {
          trackToolCall(toolCall.toolCallId, messageId, toolCall.toolName);
        }

        console.log(`🔧 New tool message started: ${messageId} for ${toolCall.toolName} (${toolCall.toolCallId})`);
        console.log(`🔧 Active tool calls: ${state.activeToolCalls.size}`);

        // Save immediately with 'pending' status so widget appears in UI
        const toolMessage: Message = {
          messageId,
          channelId,
          role: 'assistant',
          agentId,
          sender: agentSender,
          content: {
            type: 'tool_execution',
            toolCallId: toolCall.toolCallId,
            toolName: toolCall.toolName,
            mcaId: toolCall.mcaId,
            ...(toolCall.appId ? { appId: toolCall.appId } : {}),
            input: toolCall.input,
            status: 'pending',
          },
          timestamp: new Date().toISOString(),
          // MUW-F1: stamp turnId for redaction linkage across all bubbles of the turn.
          ...(state.turnId ? { turnId: state.turnId } : {}),
        };

        await channelManager.saveMessage(toolMessage);
        broadcastToChannel(channelId, {
          type: 'message',
          channelId,
          message: toolMessage,
        });
        console.log(`🔧 Saved tool message (pending): ${messageId}`);
      }

      return messageId;
    },
  };
}

export type StreamingHelpers = ReturnType<typeof createStreamingHelpers>;

export type OwnerEvent = { userId: UserId; event: Record<string, unknown> };

export type BroadcastToChannel = (channelId: string, event: any, owner?: OwnerEvent) => void;

export async function broadcastAboutMessage(
  deps: {
    channelManager: Pick<ChannelManager, 'getMessage' | 'getChannel'>;
    broadcastToChannel: BroadcastToChannel;
  },
  channelId: string,
  messageId: string | undefined,
  event: Record<string, unknown>,
  forNonOwner: (stored: Message) => Record<string, unknown>,
): Promise<void> {
  const stored = messageId ? await deps.channelManager.getMessage(messageId) : null;
  if (!stored?.redacted) return deps.broadcastToChannel(channelId, event);
  const owner = (await deps.channelManager.getChannel(channelId))?.userId;
  deps.broadcastToChannel(channelId, forNonOwner(stored), owner ? { userId: owner, event } : undefined);
}

/**
 * The largest structured tool result kept for a renderer (serialized bytes).
 * Past it the card shows the text output only.
 * @spec AAUI-REQ-7
 */
export const MAX_STRUCTURED_CONTENT_BYTES = 256 * 1024;

/** `value` when it is a JSON object or array within the cap, else undefined. */
export function boundedStructuredContent(value: unknown): unknown {
  if (value === undefined || value === null || typeof value !== 'object') return undefined;
  try {
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json, 'utf8') > MAX_STRUCTURED_CONTENT_BYTES) return undefined;
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

export function withoutToolResult({
  toolOutput,
  toolError,
  attachments,
  structuredContent,
  ...rest
}: Record<string, unknown>): Record<string, unknown> {
  return rest;
}
