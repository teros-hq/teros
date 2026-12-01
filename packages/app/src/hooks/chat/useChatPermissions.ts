/**
 * useChatPermissions
 *
 * Manages tool permission requests:
 * - Listens for tool_permission_request events
 * - Tracks pending permissions
 * - Provides grant/deny callbacks
 * - Builds PermissionContextValue
 */

import { useCallback, useEffect, useMemo, useRef } from "react"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useChatStore } from "../../store/chatStore"
import type { Message } from "../../store/chatStore"
import { extractPendingFromMessages } from "./pending-extraction"
import type { PermissionContextValue } from "../../components/mca"
import { usePermissionSound } from "../usePermissionSound"
import i18n from "i18next"

// ============================================
// HOOK
// ============================================

export function useChatPermissions(channelId: string | undefined): PermissionContextValue {
  const client = getTerosClient()
  const { playPermissionSound } = usePermissionSound()

  // Track pending permission requests: requestId -> {messageId, toolCallId, appId, toolName, noteId?}
  // GAP-H: noteId links the system message (obs-perm-*) created for observer events,
  // so onGrant/onDeny can clean it from the chat on resolution.
  const pendingPermissions = useRef<
    Map<
      string,
      { messageId: string; toolCallId: string; appId: string; toolName: string; noteId?: string }
    >
  >(new Map())

  // ----------------------------------------
  // EFFECT: DB rehydration on mount (TER-340)
  // ----------------------------------------
  // When a tab is opened fresh via "Go to approve" (or reload), the channel messages
  // arrive via getChannelMessages → chatStore.channelMessages[channelId]. If any has
  // `content.status === 'pending_permission'` + `permissionRequestId` + `appId` (persisted
  // by streaming-state.updateToolStatus), we rebuild `pendingPermissions.current`
  // from the DB state without depending on the backend's live broadcast.
  //
  // Without this, the flow depended on the WS re-broadcast (`restorePendingApprovals`) arriving
  // BEFORE `getChannelMessages` populates the store, leaving the fallback lookup empty
  // and discarding every pending except the first one (timing-dependent).
  //
  // The hook works as a consumer of the DB state for correctness; the WS broadcast stays
  // as a live delta (correct in the normal flow, redundant here — the idempotency check
  // below prevents double registration).
  const channelMessageIds = useChatStore((state) =>
    channelId ? state.channelMessages[channelId] : undefined,
  )
  useEffect(() => {
    if (!channelId || !channelMessageIds || channelMessageIds.length === 0) return
    const entries = extractPendingFromMessages(channelMessageIds, useChatStore.getState().messages)
    for (const entry of entries) {
      if (pendingPermissions.current.has(entry.requestId)) continue // idempotent
      pendingPermissions.current.set(entry.requestId, {
        messageId: entry.messageId,
        toolCallId: entry.toolCallId,
        appId: entry.appId,
        toolName: entry.toolName,
      })
    }
  }, [channelId, channelMessageIds])

  // ----------------------------------------
  // Local resolution of the hook's state
  // ----------------------------------------
  /**
   * Helper shared by the resolution callbacks (grant/deny).
   *
   * - If the pending's `messageId` is synthetic (`observed:<channel>:<toolCallId>`),
   *   we do not call `upsertToolMessage` — the message does not exist in the local store
   *   (the card lives in another channel) and the call would be a silent no-op.
   * - If the pending has a `noteId`, remove the system message from the store on resolution
   *   (without this they pile up indefinitely).
   */
  const resolvePendingLocally = useCallback(
    (
      requestId: string,
      update: { status: 'running' } | { status: 'failed'; error: string },
    ) => {
      const pending = pendingPermissions.current.get(requestId)
      if (!pending) return

      const isSyntheticMessageId = pending.messageId.startsWith('observed:')
      if (!isSyntheticMessageId) {
        useChatStore.getState().upsertToolMessage(pending.messageId, channelId ?? '', {
          toolCallId: pending.toolCallId,
          toolName: pending.toolName,
          ...update,
          permissionRequestId: undefined,
        })
      } else {
        // The real card lives in another channel — the visual update will be done by
        // that channel when it receives tool_status_update through its own subscription.
        console.log(
          `🔐 Skipping local upsertToolMessage for synthetic messageId (observer event): ${pending.messageId}`,
        )
      }

      if (pending.noteId && channelId) {
        useChatStore.getState().deleteMessage(pending.noteId, channelId)
      }
      pendingPermissions.current.delete(requestId)
    },
    [channelId],
  )

  // ----------------------------------------
  // EFFECT: Tool Permission Requests
  // ----------------------------------------
  useEffect(() => {
    const handlePermissionRequest = (data: any) => {
      const { requestId, toolName, appId, messageId, toolCallId, restored, observedChannelId } = data
      const eventChannelId: string | undefined = data.channelId

      // GAP-C: the WS client is a singleton — if the user has N tabs open, N hooks
      // receive this same event. Filter: only the hook whose `channelId` matches
      // the event's target (or that is NOT in any chat — then the hook with channelId
      // undefined processes nothing) should run the handler. Without this filter, N
      // duplicate "El sub-agente necesita aprobación" system messages are created.
      //
      // Valid cases to process:
      //   - eventChannelId === channelId (event from the hook's current chat)
      //   - observedChannelId === channelId (we are the observer; the sub-channel told us)
      // Any other case → ignore (the event is going to another tab).
      if (eventChannelId && channelId && eventChannelId !== channelId && observedChannelId !== channelId) {
        return
      }

      // TER-340: idempotency check — rehydration from the DB may already have registered
      // this requestId. If it is already in the ref, the live broadcast is redundant (same state).
      // Except when it is `restored: true` with potentially updated data, in which case
      // we refresh the entry but do NOT duplicate the sound or the system message.
      if (pendingPermissions.current.has(requestId)) {
        if (!restored) {
          // Live broadcast after rehydration — silent noop.
          return
        }
        // Restored broadcast after rehydration — we refresh fields but without re-emitting UX.
        const existing = pendingPermissions.current.get(requestId)!
        pendingPermissions.current.set(requestId, {
          ...existing,
          toolName: toolName ?? existing.toolName,
          appId: appId ?? existing.appId,
        })
        return
      }

      console.log("🔐 Tool permission request received:", data)
      // Play notification sound so the user knows action is required
      playPermissionSound()

      // TER-338: events with `observedChannelId` are emitted by the parent (observer)
      // channel of a delegated / headless sub-channel. The tool call card lives in the
      // sub-channel — the user watching the parent never has the message in their local
      // store. We treat the observer event as a routing hint: the same lookup that
      // GAP-3 uses (search by toolCallId across local messages) is what we want, falling
      // back to "render a centralized modal" when the card isn't visible at all.
      const isObserverEvent = !!observedChannelId

      // GAP-3 + TER-338: resolve the messageId via fallback lookup when:
      //   - restored: original message may have been evicted from the store
      //   - isObserverEvent: card lives in another channel the user may not be viewing
      // In both cases we search the local store by toolCallId across the channel's
      // messages so the grant/deny can be applied to the visible card.
      let resolvedMessageId: string | undefined = messageId
      const needsFallback =
        toolCallId && (restored || isObserverEvent || !messageId || !useChatStore.getState().messages[messageId])
      if (needsFallback) {
        const state = useChatStore.getState()
        // When it is an observer event, the card lives in the sub-channel — look there.
        const sourceChannelId = observedChannelId ?? eventChannelId
        const channelMessageIds = (sourceChannelId && state.channelMessages[sourceChannelId]) || []
        for (const candidateId of channelMessageIds) {
          const m = state.messages[candidateId]
          if (m?.content && (m.content as any).toolCallId === toolCallId) {
            resolvedMessageId = candidateId
            console.warn(
              `🔐 Permission resolved via fallback lookup (${isObserverEvent ? 'observer' : 'restored'}): ` +
                `original messageId=${messageId} not in store, found by toolCallId=${toolCallId} → ${resolvedMessageId}`,
            )
            break
          }
        }
      }

      if (resolvedMessageId && toolCallId) {
        // Only register in memory so grant/deny callbacks can resolve the request.
        // The visual state (status, permissionRequestId, appId) is already set by the
        // tool_status_update event — that is the single source of truth for the UI.
        pendingPermissions.current.set(requestId, { messageId: resolvedMessageId, toolCallId, appId, toolName })
      } else if (toolCallId && isObserverEvent) {
        // TER-338: card lives in a sub-channel we haven't opened. Register the request
        // anyway so the centralized PendingApprovalsWindow can show it, and emit a
        // system message to the parent so the user knows there's an action waiting.
        // GAP-D: the synthetic messageId `observed:...` causes a silent no-op in
        //        useChatStore.updateToolCall — the callbacks detect it and skip it.
        // GAP-H: we track noteId for cleanup in onGrant/onDeny.
        // GAP-I: type 'system_notice' (informative, not an error) instead of 'error'.
        const syntheticMessageId = messageId ?? `observed:${observedChannelId}:${toolCallId}`
        let noteId: string | undefined
        if (channelId) {
          noteId = `obs-perm-${requestId}`
          const noteMessage: Message = {
            id: noteId,
            channelId,
            content: {
              // If the renderer does not know 'system_notice' it degrades to system sender → neutral text,
              // better than 'error' which paints red (semantically wrong for a pending
              // action that is NOT a failure).
              type: "system_notice" as any,
              userMessage: i18n.t("permission.subAgentNeedsApproval", { tool: toolName }),
              technicalMessage: `Observed permission request from channel ${observedChannelId} — toolCallId ${toolCallId}`,
            } as any,
            sender: "system",
            timestamp: new Date(),
          }
          useChatStore.getState().upsertMessage(noteMessage)
        }
        pendingPermissions.current.set(requestId, {
          messageId: syntheticMessageId,
          toolCallId,
          appId,
          toolName,
          noteId,
        })
      } else {
        // Fail-safe: when the backend can't resolve the tool call context for
        // a permission request, the frontend has no way to render the inline
        // ControlsBar, so the user can't decide. Auto-DENY (not auto-accept) —
        // a missed legitimate execution is recoverable; an unauthorised
        // destructive action is not. Especially important for the irreversible
        // flag introduced in TER-186/feat-renderer-ux-v2: a tool marked
        // `irreversible: true` must never silently bypass user approval.
        console.error("🔐 BUG: Permission request missing messageId or toolCallId — auto-DENYING for safety", data)
        client.respondToToolPermission(requestId, false)

        if (channelId) {
          const errorMessage: Message = {
            id: `error-perm-${Date.now()}`,
            channelId,
            content: {
              type: "error",
              errorType: "unknown",
              userMessage: i18n.t("permission.autoDenied", { tool: toolName }),
              technicalMessage: `tool_permission_request sin messageId/toolCallId. requestId: ${requestId}, appId: ${appId}, irreversible: ${data.irreversible ?? 'unknown'}`,
            },
            sender: "system",
            timestamp: new Date(),
          }
          useChatStore.getState().upsertMessage(errorMessage)
        }
      }
    }

    client.on("tool_permission_request", handlePermissionRequest)
    return () => {
      client.off("tool_permission_request", handlePermissionRequest)
    }
  }, [client, channelId, playPermissionSound, resolvePendingLocally])

  // ----------------------------------------
  // Callbacks
  // ----------------------------------------

  const onGrant = useCallback(
    (requestId: string) => {
      console.log("🔐 Permission granted:", requestId)
      client.respondToToolPermission(requestId, true)
      resolvePendingLocally(requestId, { status: 'running' })
    },
    [client, resolvePendingLocally],
  )

  const onGrantAlways = useCallback(
    async (requestId: string, appId: string, toolName: string) => {
      console.log("🔐 Permission granted always:", requestId, appId, toolName)
      client.respondToToolPermission(requestId, true)
      resolvePendingLocally(requestId, { status: 'running' })

      try {
        await client.app.updateToolPermission(appId, toolName, "allow")
        console.log("🔐 Tool permission updated to allow:", toolName)
      } catch (err) {
        console.error("🔐 Failed to update tool permission:", err)
      }
    },
    [client, resolvePendingLocally],
  )

  const onDeny = useCallback(
    (requestId: string) => {
      console.log("🔐 Permission denied:", requestId)
      client.respondToToolPermission(requestId, false)
      resolvePendingLocally(requestId, { status: 'failed', error: i18n.t("permission.deniedByUser") })
    },
    [client, resolvePendingLocally],
  )

  const onDenyAlways = useCallback(
    async (requestId: string, appId: string, toolName: string) => {
      console.log("🔐 Permission denied always:", requestId, appId, toolName)
      client.respondToToolPermission(requestId, false)
      resolvePendingLocally(requestId, { status: 'failed', error: i18n.t("permission.deniedForever") })

      try {
        await client.app.updateToolPermission(appId, toolName, "forbid")
        console.log("🔐 Tool permission updated to deny:", toolName)
      } catch (err) {
        console.error("🔐 Failed to update tool permission:", err)
      }
    },
    [client, resolvePendingLocally],
  )

  // ----------------------------------------
  // Memoized context value
  // ----------------------------------------
  const permissionContextValue = useMemo<PermissionContextValue>(
    () => ({ onGrant, onGrantAlways, onDeny, onDenyAlways }),
    [onGrant, onGrantAlways, onDeny, onDenyAlways],
  )

  return permissionContextValue
}
