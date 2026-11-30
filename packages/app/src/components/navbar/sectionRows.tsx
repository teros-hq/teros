/**
 * The rows of navbar v1's live sections — Agents, Projects and Conversations —
 * with their press actions. Navbar (v1) renders them in its sections and the
 * rail widgets of the `agents`, `conversations` and Tasks windows render them
 * in navbar v2, so both navbars draw and act with the same code.
 *
 * `SideItem` and `ConversationAvatar` moved here from Navbar.tsx unchanged; the
 * row styles are the navbar's (`navbarV2/primitives` holds the same sheet,
 * lifted verbatim from Navbar.tsx).
 *
 * @spec NAV-REQ-22
 */
import type React from "react"
import { useCallback, useMemo, useState } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import { useTranslation } from "react-i18next"
import { useChatStore } from "../../store/chatStore"
import { type NavbarAgent, useNavbarStore } from "../../store/navbarStore"
import { selectActiveContainerId, useTilingStore } from "../../store/tilingStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { getResolvedFlag, useFeatureFlagsStore } from "../../store/featureFlagsStore"
import { useVoiceSession } from "../../contexts/VoiceSessionContext"
import { useClickModifiers } from "../../hooks/useClickModifiers"
import type { RecentConversation, ConversationTotals } from "../../hooks/navbar/useRecentConversations"
import { openTasks } from "../../windows/TodoWindow/scope/openTasks"
import { Avatar } from "../Avatar"
import { PresenceDot } from "../voice/PresenceDot"
import { useColors } from "../mca/primitives/useColors"
import { fx } from "../../styles/fx"
import { EmptyHint, IconBtn, Ph } from "../ui/ds"
import { findActiveWindowId, relTime, useNavbarStyles } from "../navbarV2/primitives"

// ========================================
// SIDEBAR ITEM (`.item`)
// ========================================

export interface SideItemProps {
  label: string
  sub?: string
  icon?: string
  leading?: React.ReactNode
  trailing?: React.ReactNode
  action?: React.ReactNode
  meta?: string
  on?: boolean
  /** Group row (Inactivas / Archivadas): smaller, quieter. */
  grp?: boolean
  /** Avatar rows hug the left edge (`.item.ag`). */
  tight?: boolean
  onPress?: (e?: any) => void
  testID?: string
}

export function SideItem({
  label,
  sub,
  icon,
  leading,
  trailing,
  action,
  meta,
  on,
  grp,
  tight,
  onPress,
  testID,
}: SideItemProps) {
  const c = useColors()
  const styles = useNavbarStyles()
  const [hover, setHover] = useState(false)
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      {...(Platform.OS === "web"
        ? { onHoverIn: () => setHover(true), onHoverOut: () => setHover(false) }
        : {})}
      style={({ pressed }) => [
        styles.item,
        grp && styles.itemGrp,
        tight && styles.itemTight,
        (hover || pressed) && !on && styles.itemHover,
        on && styles.itemOn,
        pressed && { transform: [{ scale: 0.985 }] },
      ]}
    >
      {on ? <View {...fx("pip")} style={styles.itemPip} /> : null}
      {leading ??
        (icon ? (
          <Ph name={icon} size={grp ? 12 : 16} color={on ? c.accent : grp ? c.text3 : c.text2} />
        ) : null)}
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "baseline", gap: 4 }}>
        <Text
          style={[
            styles.itemText,
            grp && styles.itemGrpText,
            (hover || on) && { color: on ? c.accent : c.text },
            // With a role beside it the name never gives way: the role is what
            // truncates. (Alone, a long label still ellipsizes.)
            sub ? { flexShrink: 0, maxWidth: "100%" } : null,
          ]}
          numberOfLines={1}
        >
          {label}
        </Text>
        {sub ? (
          <Text
            style={[styles.itemSub, { minWidth: 0 }, on && { color: c.accent, opacity: 0.8 }]}
            numberOfLines={1}
          >
            · {sub}
          </Text>
        ) : null}
      </View>
      {action && hover ? action : meta ? <Text style={styles.itemMeta}>{meta}</Text> : null}
      {trailing}
    </Pressable>
  )
}

/**
 * The agent's avatar in a sidebar conversation row: it shows the working
 * state (the thinking glow) while that agent is working in THAT channel.
 */
export function ConversationAvatar({
  channelId,
  name,
  imageUrl,
}: {
  channelId: string
  name: string
  imageUrl?: string | null
}) {
  const working = useChatStore((state) => state.channels[channelId]?.isTyping ?? false)
  return (
    <Avatar name={name} imageUrl={imageUrl} size={28} isAgent status={working ? "busy" : "live"} />
  )
}

// ========================================
// SHARED STATE
// ========================================

/** Whether the focused window is of `type` (and matches): the "on" state of a row. */
export function useIsWindowOn() {
  const activeContainerId = useTilingStore(selectActiveContainerId)
  const activeLayout = useTilingStore((s) => s.desktops[s.activeDesktopIndex]?.layout ?? null)
  const tilingWindows = useTilingStore((s) => s.windows)
  const activeWin = useMemo(() => {
    const id = findActiveWindowId(activeLayout, activeContainerId)
    return id ? (tilingWindows[id] ?? null) : null
  }, [activeLayout, activeContainerId, tilingWindows])
  return useCallback(
    (type: string, match?: (props: Record<string, any>) => boolean) =>
      !!activeWin && activeWin.type === type && (match ? match(activeWin.props ?? {}) : true),
    [activeWin],
  )
}

/** Open a window from a row: closes the mobile drawer; ctrl/cmd/middle-click opens a new tab. */
function useRowOpen() {
  const { shouldOpenInNewTab } = useClickModifiers()
  const openWindow = useTilingStore((s) => s.openWindow)
  const setMobileMenuOpen = useNavbarStore((s) => s.setMobileMenuOpen)
  return { openWindow, setMobileMenuOpen, shouldOpenInNewTab }
}

// ========================================
// AGENTS
// ========================================

/** The agents section's rows: avatar (with the voice presence dot), first name · role, chat on hover. */
export function AgentRows({ agents }: { agents: NavbarAgent[] }) {
  const { t } = useTranslation()
  const isOn = useIsWindowOn()
  const { openWindow, setMobileMenuOpen, shouldOpenInNewTab } = useRowOpen()

  // v2 (ui-evolution §3.7): voice presence in the navbar. The provider already
  // wraps the Navbar (app/(workspace)/_layout.tsx) — the dot just reads the
  // context. Gated behind voice.enabled && voice.mode-ui: with the flag off,
  // the agent rows render exactly as before (zero regression).
  const voiceModeUiFlags = useFeatureFlagsStore((s) => s.flags)
  const voiceModeUiEnabled =
    getResolvedFlag<boolean>({ flags: voiceModeUiFlags }, "voice.enabled") &&
    getResolvedFlag<boolean>({ flags: voiceModeUiFlags }, "voice.mode-ui")
  const voiceSession = useVoiceSession()
  const voiceActiveAgentId =
    voiceModeUiEnabled && voiceSession.presence !== "off" ? voiceSession.activeAgentId : null

  const handleOpenAgent = (agentId: string, e?: any) => {
    setMobileMenuOpen(false)
    const inNewTab = e && shouldOpenInNewTab(e)
    openWindow(
      "agent",
      { agentId, workspaceId: useWorkspaceStore.getState().activeWorkspaceId ?? undefined },
      inNewTab,
    )
  }

  const startChatWith = (agent: { agentId: string; name: string }, e?: any) => {
    setMobileMenuOpen(false)
    openWindow(
      "chat",
      {
        agentId: agent.agentId,
        agentName: agent.name,
        workspaceId: useWorkspaceStore.getState().activeWorkspaceId ?? undefined,
      },
      e ? shouldOpenInNewTab(e) : false,
    )
  }

  return (
    <>
      {agents.map((agent) => {
        const firstName = agent.name.split(" ")[0]
        return (
          <SideItem
            key={agent.agentId}
            testID={`nav-agent-${agent.agentId}`}
            on={isOn("agent", (p) => p.agentId === agent.agentId)}
            onPress={(e) => handleOpenAgent(agent.agentId, e)}
            leading={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Avatar name={agent.name} imageUrl={agent.avatarUrl} size={28} isAgent />
                {voiceActiveAgentId === agent.agentId && (
                  <PresenceDot
                    presence={voiceSession.presence}
                    mode={voiceSession.mode}
                    activity={voiceSession.activity}
                  />
                )}
              </View>
            }
            label={firstName}
            sub={agent.role}
            action={
              <IconBtn
                icon="chat-circle"
                plain
                sm
                onPress={(e) => startChatWith(agent, e)}
                title={t("nav.newChat")}
              />
            }
            tight
          />
        )
      })}
    </>
  )
}

// ========================================
// PROJECTS
// ========================================

export interface LiveProject {
  projectId: string
  name: string
}

/** The projects the section lists: the tree's project nodes that are not archived. */
export function liveProjects(treeProjects: Array<{ nodeId: string; name: string; archived?: boolean }>): LiveProject[] {
  return treeProjects.filter((p) => !p.archived).map((p) => ({ projectId: p.nodeId, name: p.name }))
}

/** The projects section's rows; a press opens the project in the workspace's Tasks window. */
export function ProjectRows({
  workspaceId,
  projects,
  showEmpty = true,
}: {
  workspaceId: string | null | undefined
  projects: LiveProject[]
  /** The "no projects" hint when the list is empty. */
  showEmpty?: boolean
}) {
  const { t } = useTranslation()
  const isOn = useIsWindowOn()
  const { setMobileMenuOpen, shouldOpenInNewTab } = useRowOpen()
  return (
    <>
      {showEmpty && projects.length === 0 ? <EmptyHint>{t("nav.noProjects")}</EmptyHint> : null}
      {projects.map((project) => (
        <SideItem
          key={project.projectId}
          testID={`nav-project-${project.projectId}`}
          on={isOn("todo", (p) => p.scopeId === project.projectId)}
          onPress={(e) => {
            setMobileMenuOpen(false)
            // @spec TASKW-REQ-12 — the project in the workspace's Tasks window, reused when open.
            openTasks(workspaceId, { scopeId: project.projectId }, { inNewTab: shouldOpenInNewTab(e) })
          }}
          icon="kanban"
          label={project.name}
        />
      ))}
    </>
  )
}

// ========================================
// CONVERSATIONS
// ========================================

/** The conversations section's rows: the recent ten, then "N more" / Inactive and Archived. */
export function ConversationRows({
  conversations,
  totals,
}: {
  conversations: RecentConversation[]
  totals: ConversationTotals
}) {
  const { t } = useTranslation()
  const isOn = useIsWindowOn()
  const { openWindow, setMobileMenuOpen, shouldOpenInNewTab } = useRowOpen()
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const { active: totalActiveConvs, inactive: totalInactiveConvs, archived: totalArchivedConvs } = totals

  const handleOpenConversation = (channelId: string, e?: any) => {
    setMobileMenuOpen(false)
    const inNewTab = e && shouldOpenInNewTab(e)
    openWindow("chat", { channelId }, inNewTab)
  }

  return (
    <>
      {conversations.map((conv) => (
        <SideItem
          key={conv.channelId}
          testID={`nav-conversation-${conv.channelId}`}
          on={isOn("chat", (p) => p.channelId === conv.channelId)}
          onPress={(e) => handleOpenConversation(conv.channelId, e)}
          leading={
            <ConversationAvatar
              channelId={conv.channelId}
              name={conv.agentName || conv.title || "C"}
              imageUrl={conv.agentAvatarUrl}
            />
          }
          label={conv.title || t("nav.newConversation")}
          meta={relTime(conv.lastMessageAt)}
          tight
        />
      ))}
      {(totalActiveConvs > 10 || totalInactiveConvs > 0) && (
        <SideItem
          grp
          icon="caret-right"
          label={
            totalActiveConvs > 10
              ? t("nav.moreConversations", { count: totalActiveConvs - 10 })
              : t("nav.inactive")
          }
          meta={totalActiveConvs > 10 ? undefined : String(totalInactiveConvs)}
          onPress={() => {
            setMobileMenuOpen(false)
            openWindow("conversations", { workspaceId: activeWorkspaceId ?? undefined })
          }}
        />
      )}
      {totalArchivedConvs > 0 && (
        <SideItem
          grp
          icon="caret-right"
          label={t("nav.archived")}
          meta={String(totalArchivedConvs)}
          on={isOn("archived-conversations")}
          onPress={() => {
            setMobileMenuOpen(false)
            openWindow("archived-conversations", {
              workspaceId: activeWorkspaceId ?? undefined,
            })
          }}
        />
      )}
    </>
  )
}
