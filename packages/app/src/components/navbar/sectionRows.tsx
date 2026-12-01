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
 * @spec ATTN-REQ-1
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
import { agentStateKey, useAgentStateColor, useAgentStates } from "../../hooks/useAgentStates"
import type { RecentConversation, ConversationTotals } from "../../hooks/navbar/useRecentConversations"
import { openTasks } from "../../windows/TodoWindow/scope/openTasks"
import { Avatar } from "../Avatar"
import { PresenceDot } from "../voice/PresenceDot"
import { useColors, useMcaTheme } from "../mca/primitives/useColors"
import { colors as semanticColors } from "../mca/primitives/colors"
import { FONT_SANS } from "../mca/primitives/fonts"
import { palette } from "../ui/teros-tokens"
import { fx } from "../../styles/fx"
import { CountPill, EmptyHint, IconBtn, Ph } from "../ui/ds"
import { findActiveWindowId, relTime, useNavbarStyles } from "../navbarV2/primitives"

// ========================================
// SIDEBAR ITEM (`.item`)
// ========================================

export interface SideItemProps {
  label: string
  sub?: string
  /** Ink for `sub` — a live state word ("Te necesita") is written in its colour. */
  subColor?: string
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
  /** A second line under the label, in `noteColor` ("Te necesita"). @spec ATTN-REQ-1 */
  note?: string
  noteColor?: string
  /** The row's tone wash (and, in dark, its inset edge): what waits on you. @spec ATTN-REQ-1 */
  wash?: { bg: string; edge?: string }
  onPress?: (e?: any) => void
  testID?: string
}

export function SideItem({
  label,
  sub,
  subColor,
  note,
  noteColor,
  wash,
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
        (hover || pressed) && !on && !wash && styles.itemHover,
        on && styles.itemOn,
        // What waits on you keeps its wash even when hovered or open: the pip and
        // the accent title still say it is the focused one.
        wash && {
          backgroundColor: wash.bg,
          paddingVertical: 6,
          marginBottom: 4,
          ...(wash.edge
            ? Platform.OS === "web"
              ? ({ boxShadow: `inset 0 0 0 1px ${wash.edge}` } as object)
              : { borderWidth: 1, borderColor: wash.edge }
            : null),
        },
        pressed && { transform: [{ scale: 0.985 }] },
      ]}
    >
      {on ? <View {...fx("pip")} style={styles.itemPip} /> : null}
      {leading ??
        (icon ? (
          <Ph name={icon} size={grp ? 12 : 16} color={on ? c.accent : grp ? c.text3 : c.text2} />
        ) : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ minWidth: 0, flexDirection: "row", alignItems: "baseline", gap: 4 }}>
          <Text
            style={[
              styles.itemText,
              grp && styles.itemGrpText,
              (hover || on || wash) && { color: on ? c.accent : c.text },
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
              style={[
                styles.itemSub,
                { minWidth: 0 },
                subColor ? { color: subColor } : null,
                on && { color: c.accent, opacity: 0.8 },
              ]}
              numberOfLines={1}
            >
              · {sub}
            </Text>
          ) : null}
        </View>
        {note ? (
          <Text
            style={[styles.itemSub, { fontSize: 12, lineHeight: 16 }, noteColor ? { color: noteColor } : null]}
            numberOfLines={1}
          >
            {note}
          </Text>
        ) : null}
      </View>
      {action && hover ? action : meta ? <Text style={styles.itemMeta}>{meta}</Text> : null}
      {trailing}
    </Pressable>
  )
}

/**
 * What a sidebar conversation row shows in the time's place: its unread count,
 * else the time of the last message. (A waiting row shows the Review pill.)
 */
function ConversationSignal({ unread, time }: { unread: number; time?: string }) {
  const styles = useNavbarStyles()
  if (unread > 0) return <CountPill n={unread} tone="mint" />
  return time ? <Text style={styles.itemMeta}>{time}</Text> : null
}

/**
 * The waiting row's call to act (DS rule 19, high importance): the amber
 * tone's own fill, ink Main/900. Not a pressable of its own — the row is.
 * @spec ATTN-REQ-1
 */
function ReviewPill({ channelId }: { channelId: string }) {
  const { t } = useTranslation()
  return (
    <View
      testID={`nav-review-${channelId}`}
      style={{
        height: 22,
        paddingHorizontal: 10,
        borderRadius: 100,
        backgroundColor: semanticColors.amber,
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
      }}
    >
      <Text style={{ fontFamily: FONT_SANS, fontSize: 12, lineHeight: 16, color: palette.main["900"] }}>
        {t("attention.review")}
      </Text>
    </View>
  )
}

/**
 * The agent's avatar in a sidebar conversation row: the waiting badge while
 * THAT channel waits for you (@spec ATTN-REQ-1), else the working state (the
 * thinking glow) while the agent is working in it. Waiting wins: it is the one
 * that asks for action.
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
  const waiting = useChatStore((state) => state.channels[channelId]?.externalActionRequested ?? false)
  return (
    <Avatar
      name={name}
      imageUrl={imageUrl}
      size={28}
      isAgent
      status={waiting ? "waiting" : working ? "busy" : "live"}
    />
  )
}

/**
 * The waiting conversations among `conversations`, live from the chat store.
 * @spec ATTN-REQ-2
 */
function useWaitingChannelIds(conversations: RecentConversation[]): Set<string> {
  const key = useChatStore((state) =>
    conversations
      .filter((conv) => state.channels[conv.channelId]?.externalActionRequested)
      .map((conv) => conv.channelId)
      .join("\n"),
  )
  return useMemo(() => new Set(key ? key.split("\n") : []), [key])
}

/**
 * The rows in urgency order: the waiting conversations first, each group in the
 * order it was given.
 * @spec ATTN-REQ-2
 */
export function waitingFirst<T extends { channelId: string }>(rows: T[], waiting: Set<string>): T[] {
  return [...rows.filter((r) => waiting.has(r.channelId)), ...rows.filter((r) => !waiting.has(r.channelId))]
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

/**
 * The agents section's rows: avatar (with the voice presence dot), first name ·
 * role, chat on hover. While the agent is not idle its live state takes the
 * role's place, in the state's colour ("Iria · Te necesita").
 */
export function AgentRows({ agents }: { agents: NavbarAgent[] }) {
  const { t } = useTranslation()
  const states = useAgentStates()
  const stateColor = useAgentStateColor()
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
        const state = states.get(agent.agentId) ?? "idle"
        const stateKey = agentStateKey(state)
        return (
          <SideItem
            key={agent.agentId}
            testID={`nav-agent-${agent.agentId}`}
            on={isOn("agent", (p) => p.agentId === agent.agentId)}
            onPress={(e) => handleOpenAgent(agent.agentId, e)}
            leading={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Avatar
                  name={agent.name}
                  imageUrl={agent.avatarUrl}
                  size={28}
                  isAgent
                  status={state === "working" ? "busy" : "live"}
                />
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
            sub={stateKey ? t(stateKey) : agent.role}
            subColor={stateColor(state)}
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

/**
 * The conversations section's rows: the recent ten, then "N more" / Inactive and
 * Archived. A conversation that waits for you comes first, tinted amber, with
 * "Te necesita" under its title and the Review pill in the time's place.
 * @spec ATTN-REQ-1
 * @spec ATTN-REQ-2
 */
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
  // ATTN-REQ-1/2: what waits on you sorts first and wears the amber wash —
  // light the amber 100, dark the 300 veiled with its inset edge.
  const waiting = useWaitingChannelIds(conversations)
  const stateColor = useAgentStateColor()
  const c = useColors()
  const theme = useMcaTheme()
  const waitingWash = { bg: c.tint.a.bg, edge: theme === "dark" ? c.tint.a.bd : undefined }
  // What was read comes from the server: a conversation shown in the focused
  // window is marked read there (CHAN-REQ-5), so the count after a reload is right.
  const handleOpenConversation = (channelId: string, e?: any) => {
    setMobileMenuOpen(false)
    const inNewTab = e && shouldOpenInNewTab(e)
    openWindow("chat", { channelId }, inNewTab)
  }

  return (
    <>
      {conversations.length === 0 && totalArchivedConvs === 0 ? (
        <EmptyHint>{t("nav.noConversations")}</EmptyHint>
      ) : null}
      {waitingFirst(conversations, waiting).map((conv) => {
        const isWaiting = waiting.has(conv.channelId)
        return (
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
            note={isWaiting ? t("agentState.needsYou") : undefined}
            noteColor={isWaiting ? stateColor("needs") : undefined}
            wash={isWaiting ? waitingWash : undefined}
            trailing={
              isWaiting ? (
                <ReviewPill channelId={conv.channelId} />
              ) : (
                <ConversationSignal
                  time={relTime(conv.lastMessageAt)}
                  unread={isOn("chat", (p) => p.channelId === conv.channelId) ? 0 : (conv.unreadCount ?? 0)}
                />
              )
            }
            tight
          />
        )
      })}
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
