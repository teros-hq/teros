/**
 * useRecentConversations — the navbar's conversation list: the ten most recent
 * conversations of the active workspace (active first, then inactive) and the
 * per-bucket totals that feed the "N more" / Inactive / Archived rows. Moved
 * from Navbar.tsx unchanged so the Conversations section of navbar v1 and the
 * `conversations` window's rail widget (navbar v2) share it.
 *
 * The caller loads it (`refresh`) and wires `onConversationChange` to the
 * `channel_list_status` events.
 *
 * @spec NAV-REQ-22
 */
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { belongsInWorkspaceList } from "@teros/shared"
import { displayChannelName } from "../../lib/channelTitle"
import { getTerosClient } from "../../services/terosClientSingleton"
import { useChatStore } from "../../store/chatStore"
import { useNavbarStore } from "../../store/navbarStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import type { NavbarRealtimeConversation } from "./useNavbarRealtimeSync"

export interface RecentConversation {
  channelId: string
  title: string
  agentId?: string
  agentName?: string
  agentAvatarUrl?: string
  lastMessageAt?: string
  /** Unread messages, as the Conversations window counts them. */
  unreadCount?: number
}

export interface ConversationTotals {
  active: number
  inactive: number
  archived: number
}

/**
 * Puts the list's waiting state into the chat store, which every "needs you"
 * mark reads: set where the server says a conversation waits, cleared where it
 * says it no longer does.
 * @spec ATTN-REQ-5
 */
export function syncWaiting(
  channels: Array<{ channelId: string; agentId?: string; externalActionRequested?: boolean }>,
): void {
  const store = useChatStore.getState()
  for (const ch of channels) {
    if (typeof ch.externalActionRequested !== "boolean") continue
    const known = store.channels[ch.channelId]
    if (ch.externalActionRequested === (known?.externalActionRequested ?? false)) continue
    // A channel the store does not hold yet also takes its agent: the browser tab
    // counts waiting conversations by their agent's workspace (ATTN-REQ-4).
    store.updateChannel(ch.channelId, {
      externalActionRequested: ch.externalActionRequested,
      ...(!known?.agentId && ch.agentId ? { agentId: ch.agentId } : {}),
    })
  }
}

export function useRecentConversations() {
  const { t } = useTranslation()
  const client = getTerosClient()

  // Recent conversations state (loaded from backend)
  const [recentConversations, setRecentConversations] = useState<RecentConversation[]>([])
  const [totalActiveConvs, setTotalActiveConvs] = useState(0)
  const [totalInactiveConvs, setTotalInactiveConvs] = useState(0)
  const [totalArchivedConvs, setTotalArchivedConvs] = useState(0)

  // Loads the conversation list (top-10 recent + per-bucket totals) from the
  // backend and recomputes the derived state. Called on initial load AND after
  // structural channel mutations (create/archive) so the totals that feed the
  // "N more" button stay in sync with the list instead of drifting until the
  // next full reload. Reads the agents cache from the navbar store (hydrated by
  // loadData) so it needs no agent args.
  //
  // Bumped by every realtime conversation event. A `created` event triggers this refresh,
  // and a rename landing right after it is applied from its own `updated` event; if the
  // list response was read before the rename, writing it would put the old title back
  // (the whole list is replaced). So a response that raced an event is discarded and the
  // list re-fetched — the next read already includes the change.
  const conversationEventSeq = useRef(0)
  const refreshConversations = useCallback(async () => {
    const currentWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
    let channels: any[]
    for (let attempt = 0; ; attempt++) {
      const seqAtStart = conversationEventSeq.current
      channels = (await client.channel.list(currentWorkspaceId ?? undefined)).channels
      if (conversationEventSeq.current === seqAtStart || attempt >= 2) break
    }
    const threeHoursAgo = Date.now() - 3 * 60 * 60 * 1000

    // Exclude headless and sub-conversations (delegated); split into buckets.
    const parentChannels = channels.filter((ch: any) => !ch.headless && !ch.originChannelId)
    const archivedChannels = parentChannels.filter((ch: any) => ch.status === "closed")
    const nonClosedChannels = parentChannels.filter((ch: any) => ch.status !== "closed")
    const isActive = (ch: any) => {
      const lastActivity = ch.lastMessageAt || ch.lastMessage?.timestamp || ch.updatedAt
      return !!lastActivity && new Date(lastActivity).getTime() >= threeHoursAgo
    }
    const activeChannels = nonClosedChannels.filter(isActive)
    const inactiveChannels = nonClosedChannels.filter((ch: any) => !isActive(ch))

    // What waits for the person comes with the list, so it shows right after a page
    // load, before any conversation is opened (ATTN-REQ-5).
    syncWaiting(nonClosedChannels)

    setTotalActiveConvs(activeChannels.length)
    setTotalInactiveConvs(inactiveChannels.length)
    setTotalArchivedConvs(archivedChannels.length)

    // Top-10 most recent (active first, then inactive), resolved against the
    // navbar agents cache. Backend already sorts by lastMessageAt desc — no re-sort here.
    const agents = useNavbarStore.getState().agents
    const sortedChannels = [...activeChannels, ...inactiveChannels].slice(0, 10)

    setRecentConversations(
      sortedChannels.map((ch: any) => {
        const agent = agents.find((a) => a.agentId === ch.agentId)
        if (!ch.workspaceId) {
          // Superagents (workspaceId: null on the agent) are valid — no workspace.
          const isSuperagent = agent && !agent.workspaceId
          if (!isSuperagent) {
            console.warn(
              `[Navbar] Channel ${ch.channelId} has no workspaceId and agent is not a superagent — possible data integrity issue`,
            )
          }
        }
        return {
          channelId: ch.channelId,
          title: displayChannelName(ch.metadata?.name) || t("nav.chat"),
          agentId: ch.agentId,
          agentName: agent?.name,
          agentAvatarUrl: agent?.avatarUrl,
          lastMessageAt: ch.lastMessageAt || ch.lastMessage?.timestamp || ch.updatedAt,
          unreadCount: ch.unreadCount || 0,
        }
      }),
    )
  }, [client, t])

  // A decision or an app was asked for or answered: the list says which conversations wait for
  // the person (ATTN-REQ-5), so it is read again. @spec DECI-REQ-8, PREQ-REQ-6
  useEffect(() => {
    const onChanged = () => void refreshConversations()
    client.on("decision.changed", onChanged)
    client.on("app-request.changed", onChanged)
    return () => {
      client.off("decision.changed", onChanged)
      client.off("app-request.changed", onChanged)
    }
  }, [client, refreshConversations])

  // Realtime NavBar sync (TER-304) — conversations are local state with
  // NavBar-specific logic (top-10, buckets), so the events land here.
  const handleConversationChange = useCallback(
    (action: "created" | "updated" | "deleted", payload: NavbarRealtimeConversation) => {
      conversationEventSeq.current++
      if (action === "deleted") {
        setRecentConversations((prev) => prev.filter((c) => c.channelId !== payload.channelId))
        // Reconcile the bucket totals ("N more" button) with the backend — the
        // optimistic removal above only touches the visible top-10 list.
        void refreshConversations()
        return
      }
      // Resolve missing fields from (1) the previous entry (preserve agentName/
      // avatar across partial `updated` payloads like rename) and (2) the
      // navbar agents cache as final fallback. Defense-in-depth: even if a
      // backend handler emits a partial payload, the conversation keeps its
      // identity instead of regressing to a generic "Chat" without avatar.
      const navAgents = useNavbarStore.getState().agents

      setRecentConversations((prev) => {
        const prevEntry = prev.find((c) => c.channelId === payload.channelId)
        // The event reaches every session of the user, whatever workspace it
        // shows, and also fires for headless runs and sub-conversations. A
        // channel the list does not show yet is added only if it belongs in
        // this workspace's list (CHAN-REQ-12); otherwise it would appear as a
        // nameless "Chat" with a generic avatar.
        if (
          !prevEntry &&
          !belongsInWorkspaceList(payload, useWorkspaceStore.getState().activeWorkspaceId)
        ) {
          return prev
        }
        const next = prev.filter((c) => c.channelId !== payload.channelId)

        const agentId = payload.agentId ?? prevEntry?.agentId
        const agent = agentId ? navAgents.find((a) => a.agentId === agentId) : undefined
        const merged = [
          {
            channelId: payload.channelId,
            title:
              payload.title && payload.title !== "Chat"
                ? payload.title
                : prevEntry?.title || agent?.name || payload.title || t("nav.chat"),
            agentId,
            agentName: payload.agentName ?? prevEntry?.agentName ?? agent?.name,
            agentAvatarUrl: payload.agentAvatarUrl ?? prevEntry?.agentAvatarUrl ?? agent?.avatarUrl,
            lastMessageAt: payload.lastMessageAt ?? prevEntry?.lastMessageAt,
            // The server's exact count when it sends one (CHAN-REQ-5); otherwise a read event
            // clears and an unread one makes it at least 1.
            unreadCount:
              payload.unreadCount !== undefined
                ? payload.unreadCount
                : payload.hasUnread === undefined
                ? prevEntry?.unreadCount
                : payload.hasUnread
                  ? Math.max(prevEntry?.unreadCount ?? 0, 1)
                  : 0,
          },
          ...next,
        ]
        return merged
          .sort((a, b) => {
            const da = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0
            const db = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0
            return db - da
          })
          .slice(0, 10)
      })

      // A newly created channel changes the active total; reconcile it (an
      // `updated` event only mutates an existing row, so totals don't move).
      if (action === "created") {
        void refreshConversations()
      }
    },
    [refreshConversations, t],
  )

  const totals: ConversationTotals = {
    active: totalActiveConvs,
    inactive: totalInactiveConvs,
    archived: totalArchivedConvs,
  }

  return { recentConversations, totals, refreshConversations, handleConversationChange }
}
