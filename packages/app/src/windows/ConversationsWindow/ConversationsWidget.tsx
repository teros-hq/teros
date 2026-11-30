/**
 * ConversationsWidget — the rail widget of a pinned Conversations window: the
 * conversations as the Conversations section of navbar v1 lists them (the ten
 * most recent, then "N more" / Inactive and Archived), with the same rows and
 * actions. Loaded once the navbar has its agents, kept live by the
 * conversation events.
 *
 * @spec NAV-REQ-22
 */
import { useEffect } from "react"
import { View } from "react-native"
import type { WindowWidgetProps } from "../../services/windowRegistry"
import { useNavbarStore } from "../../store/navbarStore"
import { useConversationListSync } from "../../hooks/navbar/useNavbarRealtimeSync"
import { useRecentConversations } from "../../hooks/navbar/useRecentConversations"
import { ConversationRows } from "../../components/navbar/sectionRows"
import type { ConversationsWindowProps } from "./definition"

/** @spec NAV-REQ-22 */
export function ConversationsWidget(_: WindowWidgetProps<ConversationsWindowProps>) {
  const isLoaded = useNavbarStore((s) => s.isLoaded)
  const { recentConversations, totals, refreshConversations, handleConversationChange } =
    useRecentConversations()
  useConversationListSync(handleConversationChange)

  // Like navbar v1: the list loads after the agents (it resolves names and
  // avatars from them) and again whenever the navbar reloads (workspace switch,
  // reconnection).
  useEffect(() => {
    if (!isLoaded) return
    refreshConversations().catch((err) => console.error("Failed to load navbar conversations:", err))
  }, [isLoaded, refreshConversations])

  return (
    <View testID="widget-conversations">
      <ConversationRows conversations={recentConversations} totals={totals} />
    </View>
  )
}
