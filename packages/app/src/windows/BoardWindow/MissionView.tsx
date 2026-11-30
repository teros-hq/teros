/**
 * Mission — the overview of one project of the Tasks tree (UTTV-REQ-10), in the
 * look of the board's former "Misión" tab (removed in eda6d948b), minus what
 * the tree has no longer: slots, the play switch and priority.
 *
 * Two-column grid (1.55fr / 1fr, one column under a 980px pane):
 *   Left:  hero Card (name · description · meta · stacked status bar · legend)
 *          → Stat tiles → Activity feed (LGroup of LRows, grouped by day)
 *   Right: progress chart Card → Running → Blocked → Team
 *
 * Self-contained: it takes a project node id (and the workspace) and reads
 * everything itself, so whichever window the navigation design puts it in can
 * host it. The host decides what opening a task or a conversation does.
 *
 * Data: the shared To Do store — the tree (counts, running, blocked, team:
 * live with the tree and the board) and the project's activity
 * (get-project-activity, reloaded on every `todo_node_changed`).
 *
 * @spec UTTV-REQ-10
 * @spec UTTV-REQ-7
 */

import React, { useEffect, useMemo, useRef, useState } from "react"
import { Platform, Pressable, TouchableOpacity, View } from "react-native"
import { useTranslation } from "react-i18next"
import { Avatar } from "../../components/Avatar"
import { colors as semantic } from "../../components/mca/primitives/colors"
import { useColors } from "../../components/mca/primitives/useColors"
import { AppSpinner, FullscreenLoader } from "../../components/ui"
import {
  Badge,
  Card,
  Dot,
  EmptyHint,
  EmptyState,
  LGroup,
  LRow,
  Page,
  Ph,
  SectionLabel,
  Stat,
  Stats,
  T,
  type BadgeTone,
} from "../../components/ui/ds"
import { subscribeApp, useAppSlice, watchActivity, type ProjectEvent } from "../TodoWindow/data/todoStore"
import { usePeople } from "../TodoWindow/data/usePeople"
import { useTodoApp } from "../TodoWindow/data/useTodoApp"
import type { NodeState } from "../TodoWindow/model/types"
import { BurnChart } from "./BurnChart"
import { CompactMarkdown } from "./CompactMarkdown"
import { KANBAN_STATES, type KanbanState } from "./kanbanModel"
import { burnupPoints, missionStatus, projectAssignees } from "./missionModel"

/** The prototype's status dots, one per state (semantic ramps, theme-agnostic). */
const STATE_COLORS: Record<KanbanState, string> = {
  planning: semantic.main500,
  pending: semantic.mint300,
  working: semantic.amber,
  blocked: semantic.red,
  review: semantic.purple200,
  done: semantic.green,
}

/** State → Badge tone (the tinted pills of the prototype). */
const STATE_TONE: Record<KanbanState, BadgeTone> = {
  planning: "muted",
  pending: "m",
  working: "a",
  blocked: "r",
  review: "i",
  done: "g",
}

/** Board-era column names (old events) → the state they map to (UTT-REQ-18). */
const COLUMN_STATE: Record<string, KanbanState> = {
  backlog: "planning",
  todo: "pending",
  to_do: "pending",
  in_progress: "working",
  blocked: "blocked",
  review: "review",
  done: "done",
}

const HUMAN_COLOR = semantic.mint300
const MUTED = semantic.main500

/**
 * Events left out of the feed: internal start/stop and linking signals (as the
 * board's feed did) and what the tree has no longer (priority, slots, play).
 */
const HIDDEN_EVENTS = new Set([
  "task.running_changed",
  "task.linked",
  "task.priority_changed",
  "board.agent_play_changed",
  "board.agent_slots_changed",
])

/** The verbs the feed knows; any other event shows its own name. */
const VERBS = new Set([
  "created",
  "started",
  "completed",
  "moved",
  "status_changed",
  "blocked",
  "cancelled",
  "assigned",
  "unassigned",
  "progress_note",
  "updated",
  "archived",
  "unarchived",
  "deleted",
  "dependency_added",
  "dependency_removed",
])

const isState = (s: unknown): s is KanbanState => typeof s === "string" && (KANBAN_STATES as readonly string[]).includes(s)
const isSystemActor = (actor: string) => actor === "system" || actor.startsWith("system:")

/** The state a movement badge names: a state (tree events) or a board column's name (board-era events). */
function stateOfLabel(label: string): KanbanState | null {
  if (isState(label)) return label
  return COLUMN_STATE[label.toLowerCase().replace(/\s+/g, "_")] ?? null
}

function pad(n: number): string {
  return String(n).padStart(2, "0")
}
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

// ── Teros logo for system events ─────────────────────────────────────────────

/** Inline Teros logo as data URI — 6 hexagon circles, drawn in `color`. */
function terosLogoUri(color: string): string {
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg width="512" height="512" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">' +
        `<circle cx="256" cy="76.8" r="35.84" fill="${color}"/>` +
        `<circle cx="411.2" cy="166.4" r="35.84" fill="${color}"/>` +
        `<circle cx="100.8" cy="166.4" r="35.84" fill="${color}"/>` +
        `<circle cx="411.2" cy="345.6" r="35.84" fill="${color}"/>` +
        `<circle cx="100.8" cy="345.6" r="35.84" fill="${color}"/>` +
        `<circle cx="256" cy="435.2" r="35.84" fill="${color}"/>` +
        "</svg>",
    )
  )
}

function ActorAvatar({ system, name, avatarUrl, agent, size = 22 }: { system: boolean; name: string; avatarUrl?: string; agent: boolean; size?: number }) {
  const c = useColors()
  if (system) {
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: c.inkPill,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
        }}
      >
        {Platform.OS === "web" ? (
          <img src={terosLogoUri(c.inkPillText)} style={{ width: size * 0.6, height: size * 0.6, objectFit: "contain" }} alt="Teros" />
        ) : (
          <Ph name="hexagon" size={size * 0.6} color={c.inkPillText} />
        )}
      </View>
    )
  }
  return <Avatar name={name} imageUrl={avatarUrl} size={size} isAgent={agent} />
}

// ── NoteText: expandable note with Markdown rendering + toggle ────────────────

const NOTE_COLLAPSED_HEIGHT = 80 // ~4-5 lines

function NoteText({ text }: { text: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const c = useColors()
  return (
    <TouchableOpacity
      activeOpacity={1}
      onPress={() => setExpanded((v) => !v)}
      style={{ marginTop: 4, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: c.borderStrong }}
    >
      <View
        style={{
          maxHeight: expanded ? 5000 : NOTE_COLLAPSED_HEIGHT,
          overflow: "hidden",
          ...(Platform.OS === "web" ? ({ transition: "max-height 0.3s ease" } as any) : {}),
        }}
      >
        <CompactMarkdown text={text} fontSize={12} />
      </View>
      {!expanded && Platform.OS === "web" && (
        <View
          style={
            {
              height: 24,
              marginTop: -24,
              marginBottom: 2,
              background: `linear-gradient(to bottom, transparent, ${c.bgStep})`,
              pointerEvents: "none",
            } as any
          }
        />
      )}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingTop: 2 }}>
        <T step="codenote" tone="text3">
          {expanded ? t("board.showLess") : t("board.showMore")}
        </T>
        <Ph name={expanded ? "caret-up" : "caret-down"} size={10} color={c.text3} />
      </View>
    </TouchableOpacity>
  )
}

// ── StatusBar: the stacked colour bar + legend ───────────────────────────────

function StatusBar({ counts, total }: { counts: Record<KanbanState, number>; total: number }) {
  const { t } = useTranslation()
  const c = useColors()
  return (
    <View style={{ gap: 10 }} testID="mission-status-bar">
      <View style={{ flexDirection: "row", height: 8, borderRadius: 100, overflow: "hidden", backgroundColor: c.wash2, gap: 2 }}>
        {KANBAN_STATES.map((s) => {
          const pct = total > 0 ? (counts[s] / total) * 100 : 0
          if (pct === 0) return null
          return <View key={s} style={{ width: `${pct}%`, backgroundColor: STATE_COLORS[s] }} />
        })}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14 }}>
        {KANBAN_STATES.map((s) => (
          <View key={s} style={{ flexDirection: "row", alignItems: "center", gap: 6 }} testID={`mission-count-${s}`}>
            <Dot color={STATE_COLORS[s]} size={6} />
            <T step="codenote" tone="text2">
              {t(`todo.state.${s}`)}
            </T>
            <T step="codenote" tone="text3">
              {counts[s]}
            </T>
          </View>
        ))}
      </View>
    </View>
  )
}

// ── TaskRow: one task under a team member, or in Running / Blocked ───────────

function TaskRow({
  title,
  color,
  running,
  right,
  note,
  onPress,
  testID,
}: {
  title: string
  color: string
  running?: boolean
  right?: string
  note?: string | null
  onPress?: () => void
  testID?: string
}) {
  const c = useColors()
  const [hover, setHover] = useState(false)
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      testID={testID}
      {...(Platform.OS === "web" ? { onHoverIn: () => setHover(true), onHoverOut: () => setHover(false) } : {})}
      style={[
        {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingVertical: 5,
          paddingHorizontal: 8,
          marginHorizontal: -8,
          borderRadius: 8,
          backgroundColor: hover && onPress ? c.nestHover : "transparent",
        },
        Platform.OS === "web" && onPress ? ({ cursor: "pointer", transition: "background 0.2s" } as any) : null,
      ]}
    >
      <Dot color={color} size={6} />
      {running ? <AppSpinner size="xs" variant="warning" /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <T step="12" tone="text2" ellipsis>
          {title}
        </T>
        {note ? (
          <T step="codenote" tone="text3" numberOfLines={2}>
            {note}
          </T>
        ) : null}
      </View>
      {right ? (
        <T step="codenote" tone="text3" style={{ textAlign: "right" }}>
          {right}
        </T>
      ) : null}
    </Pressable>
  )
}

// ============================================================================
// MAIN COMPONENT
// ============================================================================

export interface MissionViewProps {
  /** The project: the id of its node in the Tasks tree. */
  projectId: string
  /** The project's workspace (defaults to the active one). */
  workspaceId?: string
  /** What opening a task does (the host decides; without it, rows do not open). */
  onOpenTask?: (nodeId: string) => void
  /** What opening a task's conversation does (without it, no conversation link). */
  onOpenConversation?: (channelId: string) => void
  /**
   * Replaces the hero card's name and description: the Tasks window's Summary
   * puts its in-place editor there (TASKW-REQ-9).
   */
  header?: React.ReactNode
}

/**
 * @spec UTTV-REQ-10
 * @spec UTTV-REQ-7
 */
export function MissionView({ projectId, workspaceId: propWorkspaceId, onOpenTask, onOpenConversation, header }: MissionViewProps) {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const c = useColors()
  const app = useTodoApp({ workspaceId: propWorkspaceId })
  const appId = app.status === "ready" ? app.appId : null
  const { find } = usePeople(app.workspaceId)

  useEffect(() => (appId ? subscribeApp(appId) : undefined), [appId])
  useEffect(() => (appId ? watchActivity(appId, projectId) : undefined), [appId, projectId])

  const index = useAppSlice(appId, (s) => s.index)
  const treeStatus = useAppSlice(appId, (s) => s.treeStatus)
  const activity = useAppSlice(appId, (s) => s.activity[projectId])
  const activityStatus = useAppSlice(appId, (s) => s.activityStatus[projectId])

  // ── Responsive: two columns above a 980px pane ──────────────────────────
  const [paneWidth, setPaneWidth] = useState(0)
  const twoCol = paneWidth === 0 || paneWidth > 980

  const project = index.byId.get(projectId)
  const status = useMemo(() => missionStatus(index, projectId), [index, projectId])
  const team = useMemo(() => projectAssignees(status.tasks), [status.tasks])
  const today = activity ? activity.daily[activity.daily.length - 1] : null
  const points = useMemo(
    () => (activity ? burnupPoints(activity.daily, status.total, status.counts.done) : []),
    [activity, status.total, status.counts.done],
  )

  // ── Activity: the recorded events, newest first, grouped by local day ───
  const events = useMemo(() => (activity ? activity.events.filter((e) => !HIDDEN_EVENTS.has(e.eventType)) : []), [activity])
  const groups = useMemo(() => {
    const out: Array<{ key: string; date: Date; items: ProjectEvent[] }> = []
    for (const e of events) {
      const d = new Date(e.timestamp)
      const key = dayKey(d)
      const last = out[out.length - 1]
      if (last && last.key === key) last.items.push(e)
      else out.push({ key, date: d, items: [e] })
    }
    return out
  }, [events])

  // New items fade in with a violet pulse (web), as in the board's feed.
  const seenRef = useRef<Set<string> | null>(null)
  const [freshIds, setFreshIds] = useState<Set<string>>(new Set())
  useEffect(() => {
    const ids = new Set(events.map((e) => e.eventId))
    if (seenRef.current === null) {
      if (activity) seenRef.current = ids
      return
    }
    const fresh = new Set([...ids].filter((id) => !seenRef.current!.has(id)))
    seenRef.current = ids
    if (fresh.size === 0) return
    setFreshIds(fresh)
    const timer = setTimeout(() => setFreshIds(new Set()), 4500)
    return () => clearTimeout(timer)
  }, [events, activity])

  if (app.status === "noWorkspace") {
    return <EmptyState icon="kanban" title={t("board.selectWorkspace")} text={t("board.selectWorkspaceHint")} />
  }
  if (app.status === "notInstalled") {
    return <EmptyState icon="kanban" title={t("todo.notInstalled")} text={t("todo.notInstalledHint")} />
  }
  if (activityStatus === "missing" || (treeStatus === "ready" && (!project || project.kind !== "project"))) {
    return <EmptyState icon="kanban" title={t("todo.empty.missingTitle")} text={t("todo.empty.missingBody")} />
  }
  if (!appId || !project || !activityStatus || activityStatus === "loading") return <FullscreenLoader />

  const personOf = (actor: string) => {
    const kind = actor.startsWith("agent_") ? "agent" : "user"
    const person = find({ kind, id: actor })
    return { name: person ? person.name : actor, avatarUrl: person?.avatarUrl, agent: kind === "agent" }
  }
  const dayLabel = (d: Date) => {
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    const that = new Date(d)
    that.setHours(0, 0, 0, 0)
    const diff = Math.round((start.getTime() - that.getTime()) / 86400000)
    if (diff === 0) return t("board.mission.today")
    if (diff === 1) return t("board.mission.yesterday")
    const date = d.toLocaleDateString(locale, { month: "short", day: "numeric" }).toUpperCase()
    return diff > 1 ? t("board.mission.daysAgo", { date, count: diff }) : date
  }
  const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const stateName = (s: NodeState) => t(`todo.state.${s}`)
  const channelOf = (taskId: string | null) => (taskId ? index.byId.get(taskId)?.channelId : undefined)

  const metaLine = [
    t("board.mission.metaTasks", { count: status.total }),
    t("board.mission.metaTeam", { count: team.length }),
    t("board.mission.metaDone", { percent: Math.round(status.shareDone * 100) }),
  ].join(" · ")

  const statTiles: Array<{ key: string; v: number; l: string; sub?: string; accent?: boolean }> = [
    { key: "pending", v: status.counts.pending, l: stateName("pending") },
    { key: "working", v: status.counts.working, l: stateName("working") },
    { key: "blocked", v: status.counts.blocked, l: stateName("blocked") },
    { key: "review", v: status.counts.review, l: stateName("review"), accent: true },
    { key: "doneToday", v: today ? today.tasksCompleted : 0, l: t("board.mission.doneToday"), sub: t("board.mission.doneTodaySub") },
  ]

  const columnStyle = (grow: number) =>
    twoCol
      ? ({ flexGrow: grow, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: 16 } as const)
      : ({ width: "100%", minWidth: 0, gap: 16 } as const)

  /** The movement badges of an event: from → to, as states (or board-era column names). */
  const movement = (e: ProjectEvent): { from?: string; to?: string } => {
    const d = e.details ?? {}
    const from = (d.fromStatus ?? d.fromColumn) as string | undefined
    const to = (d.toStatus ?? d.toColumn) as string | undefined
    if (!to) return {}
    if (e.eventType === "task.archived" || e.eventType === "task.unarchived") return {}
    return { from, to }
  }
  const badge = (label: string) => {
    const s = stateOfLabel(label)
    return (
      <Badge tone={s ? STATE_TONE[s] : "neutral"} dot sm>
        {isState(label) ? stateName(label) : label.length > 14 ? `${label.slice(0, 14)}…` : label}
      </Badge>
    )
  }

  return (
    <Page fluid testID="mission-view">
      <View
        onLayout={(e) => setPaneWidth(e.nativeEvent.layout.width)}
        style={{ flexDirection: twoCol ? "row" : "column", alignItems: "flex-start", gap: 16, maxWidth: 1400 }}
      >
        {/* ═══ LEFT COLUMN ═══ */}
        <View style={columnStyle(1.55)}>
          {/* Hero card: name · description · meta · status bar */}
          <Card pad={20}>
            {header ?? (
              <>
                <T step="2xl" testID="mission-title">
                  {project.text}
                </T>
                {project.description ? (
                  <T step="sm" tone="text2" style={{ marginTop: 8, maxWidth: 560 }}>
                    {project.description}
                  </T>
                ) : null}
              </>
            )}
            <T step="codenote" tone="text3" style={{ marginTop: 10 }} testID="mission-meta">
              {metaLine}
            </T>
            <View style={{ marginTop: 18 }}>
              <StatusBar counts={status.counts} total={status.total} />
            </View>
          </Card>

          {/* Stat tiles */}
          <Stats cols={5}>
            {statTiles.map((m) => (
              <Stat key={m.key} v={m.v} label={m.l} sub={m.sub} accent={m.accent && m.v > 0} />
            ))}
          </Stats>

          {/* Activity feed */}
          <View testID="mission-activity">
            <SectionLabel label={t("board.mission.activity")} count={events.length} />
            {activityStatus === "error" ? (
              <EmptyHint>{t("board.mission.activityError")}</EmptyHint>
            ) : events.length === 0 ? (
              <EmptyHint>{t("board.mission.activityEmpty")}</EmptyHint>
            ) : (
              <LGroup>
                {groups.flatMap((group) => [
                  <View
                    key={`day-${group.key}`}
                    style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: c.nest }}
                  >
                    <T step="xs" tone="text2">
                      {dayLabel(group.date)}
                    </T>
                    <View style={{ flex: 1 }} />
                    <T step="codenote" tone="text3">
                      {t("board.mission.eventCount", { count: group.items.length })}
                    </T>
                  </View>,
                  ...group.items.map((e, idx) => {
                    const when = new Date(e.timestamp)
                    const prev = idx > 0 ? new Date(group.items[idx - 1].timestamp) : null
                    const showTime = !prev || hhmm(prev) !== hhmm(when)
                    const system = isSystemActor(e.actor)
                    const actor = system ? { name: t("board.mission.system"), avatarUrl: undefined, agent: false } : personOf(e.actor)
                    const verbKey = e.eventType.replace(/^(task|board)\./, "")
                    const verb = VERBS.has(verbKey) ? t(`board.mission.verb.${verbKey}`) : verbKey.replace(/_/g, " ")
                    const move = movement(e)
                    const d = e.details ?? {}
                    const target = (d.assignedAgentId ?? d.agentId) as string | undefined
                    const targetPerson = target && e.eventType === "task.assigned" ? personOf(target) : null
                    const note = e.eventType === "task.progress_note" ? (d.note as string | undefined) : undefined
                    const toState = move.to ? stateOfLabel(move.to) : null
                    const channelId = channelOf(e.taskId)
                    return (
                      <LRow
                        key={e.eventId}
                        padV={10}
                        gap={10}
                        onPress={onOpenTask && e.taskId && index.byId.has(e.taskId) ? () => onOpenTask(e.taskId!) : undefined}
                        style={
                          [
                            { alignItems: "flex-start" },
                            Platform.OS === "web" && freshIds.has(e.eventId)
                              ? ({ animation: "activityItemEnter 0.5s ease-out, activityItemPulse 3.5s ease-out 0.3s" } as any)
                              : null,
                          ] as any
                        }
                      >
                        <T step="codenote" color={showTime ? c.text3 : "transparent"} style={{ minWidth: 40, paddingTop: 4 }}>
                          {hhmm(when)}
                        </T>
                        <ActorAvatar system={system} name={actor.name} avatarUrl={actor.avatarUrl} agent={actor.agent} />
                        <View style={{ flex: 1, minWidth: 0, gap: 3 }} testID={`mission-event-${e.eventId}`}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <T step="sm">{actor.name}</T>
                            <T step="sm" tone="text2">
                              {verb}
                            </T>
                            {targetPerson ? (
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                                <Avatar name={targetPerson.name} imageUrl={targetPerson.avatarUrl} size={16} isAgent={targetPerson.agent} />
                                <T step="sm" tone="text2">
                                  {targetPerson.name}
                                </T>
                              </View>
                            ) : null}
                            {move.from ? badge(move.from) : null}
                            {move.from && move.to ? <Ph name="arrow-right" size={11} color={c.text3} /> : null}
                            {move.to ? badge(move.to) : null}
                          </View>
                          {e.taskTitle ? (
                            <T step="12" tone="text3" numberOfLines={2}>
                              {e.taskTitle}
                            </T>
                          ) : null}
                          {note ? <NoteText text={note} /> : null}
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 4 }}>
                          {channelId && onOpenConversation ? (
                            <Pressable
                              accessibilityRole="button"
                              onPress={() => onOpenConversation(channelId)}
                              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                              style={Platform.OS === "web" ? ({ cursor: "pointer" } as any) : undefined}
                            >
                              <Ph name="chat-circle" size={13} color={c.accent} />
                            </Pressable>
                          ) : null}
                          <Dot color={toState ? STATE_COLORS[toState] : e.eventType === "task.deleted" ? STATE_COLORS.blocked : MUTED} size={8} />
                        </View>
                      </LRow>
                    )
                  }),
                ])}
              </LGroup>
            )}
          </View>
        </View>

        {/* ═══ RIGHT COLUMN ═══ */}
        <View style={columnStyle(1)}>
          {/* Daily progress chart */}
          <Card pad>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 }}>
              <Ph name="chart-line-up" size={14} color={c.accent} />
              <T step="xs" tone="text2">
                {t("board.statusBurnChart")}
              </T>
            </View>
            <BurnChart points={points} />
          </Card>

          {/* Running */}
          <View testID="mission-running">
            <SectionLabel label={t("board.mission.running")} count={status.running.length} />
            {status.running.length === 0 ? (
              <EmptyHint>{t("board.mission.runningEmpty")}</EmptyHint>
            ) : (
              <LGroup>
                <View style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  {status.running.map((task) => (
                    <TaskRow
                      key={task.nodeId}
                      testID={`mission-running-${task.nodeId}`}
                      title={task.text}
                      color={STATE_COLORS[task.state as KanbanState]}
                      running
                      right={stateName(task.state as NodeState)}
                      onPress={onOpenTask ? () => onOpenTask(task.nodeId) : undefined}
                    />
                  ))}
                </View>
              </LGroup>
            )}
          </View>

          {/* Blocked */}
          <View testID="mission-blocked">
            <SectionLabel label={t("board.mission.blocked")} count={status.blocked.length} />
            {status.blocked.length === 0 ? (
              <EmptyHint>{t("board.mission.blockedEmpty")}</EmptyHint>
            ) : (
              <LGroup>
                <View style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
                  {status.blocked.map((task) => (
                    <TaskRow
                      key={task.nodeId}
                      testID={`mission-blocked-${task.nodeId}`}
                      title={task.text}
                      color={STATE_COLORS.blocked}
                      note={task.blockedReason}
                      onPress={onOpenTask ? () => onOpenTask(task.nodeId) : undefined}
                    />
                  ))}
                </View>
              </LGroup>
            )}
          </View>

          {/* Team: who has tasks in the project (UTTV-REQ-7) */}
          <View testID="mission-team">
            <SectionLabel label={t("board.mission.team")} count={team.length} />
            {team.length === 0 ? (
              <EmptyHint>{t("board.mission.teamEmpty")}</EmptyHint>
            ) : (
              <LGroup>
                {team.map((member) => {
                  const isAgent = member.assignee.kind === "agent"
                  const person = find(member.assignee)
                  const name = person ? person.name : member.assignee.id
                  const working = member.tasks.some((task) => task.running === true)
                  const active = member.tasks
                    .filter((task) => task.state !== "done" && task.state !== "planning")
                    .sort((a, b) => Number(b.running === true) - Number(a.running === true))
                  const planning = member.tasks.filter((task) => task.state === "planning").length
                  const done = member.tasks.filter((task) => task.state === "done").length
                  const key = `${member.assignee.kind}:${member.assignee.id}`
                  return (
                    <LRow key={key} padV={12} style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }} testID={`mission-member-${member.assignee.id}`}>
                        <Avatar name={name} imageUrl={person?.avatarUrl} size={28} isAgent={isAgent} status={isAgent ? (working ? "busy" : "live") : "live"} />
                        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                          <T step="sm" ellipsis style={{ flexShrink: 1 }}>
                            {name}
                          </T>
                          <T step="12" tone="text3">
                            · {isAgent ? t("board.mission.roleAgent") : t("board.mission.rolePerson")}
                          </T>
                        </View>
                        <T step="codenote" tone="text3" testID={`mission-member-open-${member.assignee.id}`}>
                          {t("project.agentOpenTasks", { count: member.open })}
                        </T>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                          <Dot color={working ? STATE_COLORS.working : isAgent ? c.text3 : HUMAN_COLOR} size={6} />
                          <T step="codenote" tone="text3">
                            {working ? t("board.mission.working") : t("board.mission.idle")}
                          </T>
                        </View>
                      </View>
                      {active.length > 0 || planning > 0 || done > 0 ? (
                        <View style={{ paddingLeft: 38, gap: 1 }}>
                          {active.map((task) => (
                            <TaskRow
                              key={task.nodeId}
                              title={task.text}
                              color={STATE_COLORS[task.state as KanbanState]}
                              running={task.running === true}
                              right={stateName(task.state as NodeState)}
                              onPress={onOpenTask ? () => onOpenTask(task.nodeId) : undefined}
                            />
                          ))}
                          {planning > 0 ? (
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 5 }}>
                              <Dot color={STATE_COLORS.planning} size={6} />
                              <T step="12" tone="text3">
                                {t("board.mission.planningCount", { count: planning })}
                              </T>
                            </View>
                          ) : null}
                          {done > 0 ? (
                            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 5 }}>
                              <Dot color={STATE_COLORS.done} size={6} />
                              <T step="12" tone="text3">
                                {t("board.mission.doneCount", { count: done })}
                              </T>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </LRow>
                  )
                })}
              </LGroup>
            )}
          </View>
        </View>
      </View>
      {Platform.OS === "web" ? <style>{ACTIVITY_FEED_CSS}</style> : null}
    </Page>
  )
}

// ─── Activity feed animation CSS (web only) ──────────────────────────────────
// Fade-in + subtle violet pulse when a new item appears at the top of the feed.
const ACTIVITY_FEED_CSS = `
  @keyframes activityItemEnter {
    0% { opacity: 0; transform: translateY(-8px) scale(0.97); }
    60% { opacity: 1; transform: translateY(0) scale(1); }
    100% { opacity: 1; transform: translateY(0) scale(1); }
  }
  @keyframes activityItemPulse {
    0% { background-color: rgba(111, 39, 255, 0); }
    20% { background-color: rgba(111, 39, 255, 0.14); }
    100% { background-color: rgba(111, 39, 255, 0); }
  }
`
